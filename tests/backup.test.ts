import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The snapshot schedule that lives in the server process. What has to hold: a
 * snapshot is a database that opens and has the data, it is due by the age of
 * the newest one rather than by process uptime, only real snapshots are ever
 * pruned, and nothing in the image runs a shell under the server — which is
 * the reason the schedule moved in here in the first place.
 */
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cf-backup-"));
process.env.DATA_DIR = dataDir;
process.env.DATABASE_PATH = path.join(dataDir, "test.db");
process.env.JOB_RUNNER = "off";

let backup: typeof import("@/server/backup");
let sqlite: typeof import("@/server/db").sqlite;

beforeAll(async () => {
  ({ sqlite } = await import("@/server/db"));
  backup = await import("@/server/backup");
  sqlite.exec("create table probe (id integer primary key, v text)");
  sqlite.prepare("insert into probe (v) values (?)").run("before the snapshot");
});

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(dataDir, "backups-"));
});

const touch = (name: string) => fs.writeFileSync(path.join(dir, name), "");
const HOUR = 3_600_000;

describe("runBackup", () => {
  it("writes a snapshot that opens, passes the integrity check and has the data", async () => {
    const file = await backup.runBackup({ dir, now: new Date("2026-11-16T18:03:23.456Z") });
    expect(path.basename(file)).toBe("app-20261116T180323Z.db");

    const copy = new Database(file, { readonly: true });
    expect(copy.pragma("integrity_check", { simple: true })).toBe("ok");
    expect(copy.prepare("select v from probe").all()).toEqual([{ v: "before the snapshot" }]);
    copy.close();
  });

  it("defaults to <DATA_DIR>/backups, where backup.sh has always written", async () => {
    const file = await backup.runBackup();
    expect(path.dirname(file)).toBe(path.join(dataDir, "backups"));
  });

  it("leaves nothing behind but the snapshot", async () => {
    await backup.runBackup({ dir, now: new Date("2026-11-16T00:00:00Z") });
    expect(fs.readdirSync(dir)).toEqual(["app-20261116T000000Z.db"]);
  });

  it("keeps the newest N and prunes the rest", async () => {
    for (const day of ["10", "11", "12", "13"]) touch(`app-202611${day}T180323Z.db`);
    await backup.runBackup({ dir, keep: 3, now: new Date("2026-11-14T18:03:24Z") });
    expect(backup.listSnapshots(dir)).toEqual([
      "app-20261114T180324Z.db",
      "app-20261113T180323Z.db",
      "app-20261112T180323Z.db",
    ]);
  });

  it("never prunes a file that is not one of its snapshots", async () => {
    // The old script globbed app-*.db, which took a hand-named copy with it.
    for (const name of ["app-before-upgrade.db", "notes.txt", "app-20261110T180323Z.db"]) touch(name);
    await backup.runBackup({ dir, keep: 1, now: new Date("2026-11-14T18:03:24Z") });
    expect(fs.readdirSync(dir).sort()).toEqual([
      "app-20261114T180324Z.db",
      "app-before-upgrade.db",
      "notes.txt",
    ]);
  });

  it("takes a pruned snapshot's -wal and -shm with it", async () => {
    // Opening a snapshot to inspect it creates these; nothing else removes them.
    for (const suffix of ["", "-wal", "-shm"]) touch(`app-20261110T180323Z.db${suffix}`);
    await backup.runBackup({ dir, keep: 1, now: new Date("2026-11-14T18:03:24Z") });
    expect(fs.readdirSync(dir)).toEqual(["app-20261114T180324Z.db"]);
  });

  it("treats a keep below one as one, rather than pruning what it just wrote", async () => {
    const file = await backup.runBackup({ dir, keep: 0, now: new Date("2026-11-14T00:00:00Z") });
    expect(fs.existsSync(file)).toBe(true);
  });

  it("clears a half-written file a dead process left, and does not count it", async () => {
    touch("app-20261113T180323Z.db.partial");
    expect(backup.listSnapshots(dir)).toEqual([]);
    expect(backup.backupDue(24 * HOUR, Date.now(), dir)).toBe(true);
    await backup.runBackup({ dir, now: new Date("2026-11-14T00:00:00Z") });
    expect(fs.readdirSync(dir)).toEqual(["app-20261114T000000Z.db"]);
  });

  it("hands a second caller the run already in flight", async () => {
    const now = new Date("2026-11-14T00:00:00Z");
    const [a, b] = await Promise.all([backup.runBackup({ dir, now }), backup.runBackup({ dir, now })]);
    expect(a).toBe(b);
    expect(backup.listSnapshots(dir)).toHaveLength(1);
  });
});

describe("backupDue", () => {
  const at = (iso: string) => new Date(iso).getTime();

  it("is due on a volume with no snapshot", () => {
    expect(backup.backupDue(24 * HOUR, Date.now(), dir)).toBe(true);
    expect(backup.backupDue(24 * HOUR, Date.now(), path.join(dir, "missing"))).toBe(true);
  });

  it("goes by the age of the newest snapshot, not by how long the process has been up", () => {
    // A container redeployed at 17:00 inherits yesterday's 18:03 snapshot. The
    // old loop slept 24h from *its* start, so a daily deploy never backed up.
    touch("app-20261112T180323Z.db");
    touch("app-20261113T180323Z.db");
    expect(backup.backupDue(24 * HOUR, at("2026-11-14T17:00:00Z"), dir)).toBe(false);
    expect(backup.backupDue(24 * HOUR, at("2026-11-14T18:03:23Z"), dir)).toBe(true);
  });

  it("reads the time from the name and ignores everything else", () => {
    expect(backup.snapshotTime("app-20260824T000000Z.db")).toBe(at("2026-08-24T00:00:00Z"));
    for (const name of ["app-before-upgrade.db", "app-20260824T000000Z.db.partial", "app.db", "x-20260824T000000Z.db"])
      expect(backup.snapshotTime(name)).toBeUndefined();
  });
});

describe("backupSettings", () => {
  const KEYS = ["BACKUP_ENABLED", "BACKUP_INTERVAL_SECONDS", "BACKUP_KEEP"] as const;
  beforeEach(() => {
    for (const k of KEYS) delete process.env[k];
  });
  afterEach(() => {
    for (const k of KEYS) delete process.env[k];
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("defaults to nightly, fourteen kept, and on only in a production build", () => {
    expect(backup.backupSettings()).toEqual({ enabled: false, intervalMs: 24 * HOUR, keep: 14 });
    vi.stubEnv("NODE_ENV", "production");
    expect(backup.backupSettings().enabled).toBe(true);
  });

  it("takes the long forms the platform needs", () => {
    vi.stubEnv("NODE_ENV", "production");
    process.env.BACKUP_ENABLED = "backup-disabled";
    process.env.BACKUP_INTERVAL_SECONDS = "3600-seconds";
    process.env.BACKUP_KEEP = "7-snapshots";
    expect(backup.backupSettings()).toEqual({ enabled: false, intervalMs: HOUR, keep: 7 });
    process.env.BACKUP_ENABLED = "backup-enabled";
    expect(backup.backupSettings().enabled).toBe(true);
  });

  it("keeps the default for a value it cannot read, instead of stopping the backups", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    process.env.BACKUP_ENABLED = "maybe";
    process.env.BACKUP_INTERVAL_SECONDS = "nightly";
    process.env.BACKUP_KEEP = "lots";
    expect(backup.backupSettings()).toEqual({ enabled: true, intervalMs: 24 * HOUR, keep: 14 });
    expect(logged).toHaveBeenCalledTimes(3);
  });

  it("floors the interval at a minute and the retention at one", () => {
    process.env.BACKUP_INTERVAL_SECONDS = "0";
    process.env.BACKUP_KEEP = "0";
    expect(backup.backupSettings()).toMatchObject({ intervalMs: 60_000, keep: 1 });
  });
});

describe("startBackupSchedule", () => {
  afterEach(() => {
    backup.stopBackupSchedule();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    delete process.env.BACKUP_ENABLED;
    fs.rmSync(path.join(dataDir, "backups"), { recursive: true, force: true });
  });

  it("takes the first snapshot shortly after start, then waits for it to age", async () => {
    fs.rmSync(path.join(dataDir, "backups"), { recursive: true, force: true });
    vi.stubEnv("NODE_ENV", "production");
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    backup.startBackupSchedule();
    backup.startBackupSchedule(); // a second call must not start a second schedule

    expect(backup.listSnapshots()).toEqual([]);
    vi.advanceTimersByTime(5_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(backup.listSnapshots()).toHaveLength(1));
    expect(backup.backupDue(24 * HOUR)).toBe(false);
  });

  it("does nothing when switched off", () => {
    process.env.BACKUP_ENABLED = "backup-disabled";
    vi.stubEnv("NODE_ENV", "production");
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval"] });
    backup.startBackupSchedule();
    expect(vi.getTimerCount()).toBe(0);
  });
});

/**
 * The regression this change exists for. The entrypoint ends in `exec node`,
 * so a job it leaves in the background becomes a child of the server, and the
 * platform's runtime detection reports a web server with a shell under it as
 * command injection — a nightly false positive on the rule that has to be
 * believed when it fires for real.
 */
describe("nothing runs a shell under the server", () => {
  const root = process.cwd();

  it("the entrypoint backgrounds nothing and does not run the backup script", () => {
    const code = fs
      .readFileSync(path.join(root, "scripts/entrypoint.sh"), "utf8")
      .split("\n")
      .filter((line) => !line.trim().startsWith("#"));
    expect(code.filter((line) => /(^|[^&])&\s*$/.test(line))).toEqual([]);
    expect(code.filter((line) => /backup\.sh|\bnohup\b|\bsetsid\b/.test(line))).toEqual([]);
    expect(code.filter((line) => line.trim() !== "").at(-1)).toBe("exec node server.js");
  });

  it("the server source does not spawn processes", () => {
    const offenders: string[] = [];
    const walk = (d: string) => {
      for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx|mjs)$/.test(entry.name) && /child_process/.test(fs.readFileSync(full, "utf8")))
          offenders.push(path.relative(root, full));
      }
    };
    walk(path.join(root, "src"));
    expect(offenders).toEqual([]);
  });
});
