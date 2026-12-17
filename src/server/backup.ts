/**
 * Scheduled snapshots of the database, taken inside the server process.
 *
 * This used to be a `while sleep; backup.sh` loop that the entrypoint left
 * running in the background. Two things were wrong with that. The entrypoint
 * ends in `exec node server.js`, so the loop became a child of the server and
 * every night the platform's runtime detection saw the web process spawn a
 * shell — the exact shape of a command injection, raised as one, and the alert
 * that has to stay quiet enough to be believed when it is real. And the loop
 * slept *before* its first snapshot, so a container redeployed more often than
 * the interval never took one at all.
 *
 * Here the snapshot is due by the age of the newest one on the volume, not by
 * how long this process has been up, and nothing is spawned: better-sqlite3's
 * online backup copies the pages through the live connection, yielding to the
 * event loop between steps, so writers are not blocked while it runs.
 *
 * `scripts/backup.sh` stays for a snapshot taken by hand before an upgrade. It
 * writes the same file names, so its snapshots count here too.
 */
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, sqlite } from "@/server/db";
import { envFlag, envNumber } from "@/server/env";

const DEFAULT_INTERVAL_SECONDS = 86_400;
const DEFAULT_KEEP = 14;
/** A zero or negative interval would otherwise snapshot in a tight loop. */
const MIN_INTERVAL_SECONDS = 60;
/** How often the schedule looks at the volume; the interval, if that is shorter. */
const CHECK_MS = 10 * 60_000;
const FIRST_CHECK_MS = 5_000;

/** `app-20260824T000000Z.db` — what `backup.sh` has always written. */
const SNAPSHOT = /^app-(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z\.db$/;
const PARTIAL = ".partial";

export function backupDir(): string {
  return path.join(DATA_DIR, "backups");
}

/** When a snapshot was taken, from its name. Anything else is not a snapshot. */
export function snapshotTime(name: string): number | undefined {
  const m = SNAPSHOT.exec(name);
  if (!m) return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number);
  return Date.UTC(y, mo - 1, d, h, mi, s);
}

/** Snapshot file names, newest first. The stamp sorts as text. */
export function listSnapshots(dir = backupDir()): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => snapshotTime(name) !== undefined)
    .sort()
    .reverse();
}

/** True when there is no snapshot, or the newest is at least `intervalMs` old. */
export function backupDue(
  intervalMs: number,
  now = Date.now(),
  dir = backupDir(),
): boolean {
  const newest = listSnapshots(dir)[0];
  if (!newest) return true;
  return now - (snapshotTime(newest) ?? 0) >= intervalMs;
}

let inFlight: Promise<string> | undefined;

/**
 * Writes one snapshot and prunes down to the newest `keep`. Returns the path.
 * A call made while one is running gets that run's result rather than a second
 * copy — two would land on the same file name within a second of each other.
 */
export function runBackup(
  opts: { keep?: number; dir?: string; now?: Date } = {},
): Promise<string> {
  inFlight ??= writeSnapshot(opts).finally(() => {
    inFlight = undefined;
  });
  return inFlight;
}

async function writeSnapshot(opts: {
  keep?: number;
  dir?: string;
  now?: Date;
}): Promise<string> {
  const dir = opts.dir ?? backupDir();
  const keep = Math.max(1, Math.floor(opts.keep ?? DEFAULT_KEEP));
  fs.mkdirSync(dir, { recursive: true });

  // A run the previous process died in the middle of. Its file never got the
  // snapshot name, so it was never counted or pruned — only left behind.
  for (const name of fs.readdirSync(dir))
    if (name.endsWith(PARTIAL)) fs.rmSync(path.join(dir, name), { force: true });

  const stamp = (opts.now ?? new Date()).toISOString().replace(/[-:]|\.\d+/g, "");
  const target = path.join(dir, `app-${stamp}.db`);
  const partial = target + PARTIAL;
  try {
    // Written under another name and renamed when complete: a half-written
    // file under the snapshot name would count as the newest, hold off the
    // next run for a whole interval and push a good snapshot out of the set.
    await sqlite.backup(partial);
    fs.renameSync(partial, target);
  } catch (error) {
    fs.rmSync(partial, { force: true });
    throw error;
  }
  console.log(`[backup] wrote ${target}`);

  for (const old of listSnapshots(dir).slice(keep)) {
    // A snapshot is a WAL-mode database like its source, so opening one to
    // look inside leaves `-wal` and `-shm` beside it. They go with it.
    for (const suffix of ["", "-wal", "-shm"])
      fs.rmSync(path.join(dir, old + suffix), { force: true });
    console.log(`[backup] pruned ${path.join(dir, old)}`);
  }
  return target;
}

export type BackupSettings = { enabled: boolean; intervalMs: number; keep: number };

/**
 * `BACKUP_ENABLED`, `BACKUP_INTERVAL_SECONDS`, `BACKUP_KEEP`, in the long forms
 * the platform needs (`backup-disabled`, `3600-seconds`, `14-snapshots`).
 *
 * On by default in a production build only: `next dev` runs this hook too, and
 * a development checkout should not grow a `data/backups` nobody asked for.
 * A value that does not parse keeps the default instead of throwing — a typo
 * in an interval must not be what stops the backups.
 */
export function backupSettings(): BackupSettings {
  const read = <T>(get: () => T | undefined, fallback: T): T => {
    try {
      return get() ?? fallback;
    } catch (error) {
      console.error(`[backup] ${(error as Error).message} Using the default.`);
      return fallback;
    }
  };
  const production = process.env.NODE_ENV === "production";
  const seconds = read(() => envNumber("BACKUP_INTERVAL_SECONDS"), DEFAULT_INTERVAL_SECONDS);
  const keep = read(() => envNumber("BACKUP_KEEP"), DEFAULT_KEEP);
  return {
    enabled: read(() => envFlag("BACKUP_ENABLED", production), production),
    intervalMs: Math.max(MIN_INTERVAL_SECONDS, seconds) * 1000,
    keep: Math.max(1, Math.floor(keep)),
  };
}

type Schedule = { timers: Array<ReturnType<typeof setTimeout>> };
const g = globalThis as unknown as { __cfBackupSchedule?: Schedule };

/**
 * Started once per process from `instrumentation.ts`. `globalThis` holds the
 * singleton for the same reason the job runner's does.
 */
export function startBackupSchedule(): void {
  if (g.__cfBackupSchedule) return;
  const { enabled, intervalMs, keep } = backupSettings();
  if (!enabled) return;

  const check = () => {
    try {
      if (!backupDue(intervalMs)) return;
    } catch (error) {
      console.error("[backup] failed", error);
      return;
    }
    runBackup({ keep }).catch((error) => console.error("[backup] failed", error));
  };

  const timers = [
    // Soon after start: a fresh volume, or one whose last snapshot predates a
    // long outage, should not wait a whole interval for its next one.
    setTimeout(check, FIRST_CHECK_MS),
    setInterval(check, Math.min(intervalMs, CHECK_MS)),
  ];
  // Do not keep the process alive for the schedule alone.
  for (const t of timers) t.unref();
  g.__cfBackupSchedule = { timers };
}

/** Tests and diagnostics: stop the schedule in this process. */
export function stopBackupSchedule(): void {
  for (const t of g.__cfBackupSchedule?.timers ?? []) clearTimeout(t);
  g.__cfBackupSchedule = undefined;
}
