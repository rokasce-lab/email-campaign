-- content_items: variant_label + sequence  ->  touchpoint_key + variant_key
--
-- Hand-written. `drizzle-kit generate` emitted plain ADD COLUMN ... NOT NULL,
-- which SQLite rejects on a non-empty table ("Cannot add a NOT NULL column with
-- default value NULL") and which would abort mid-migration, leaving the unique
-- index dropped and the old columns gone. This is the table-rebuild form
-- instead.
--
-- `defer_foreign_keys` rather than `foreign_keys=off`: the migrator wraps the
-- whole file in a transaction, and `PRAGMA foreign_keys` is a no-op inside one.
-- Deferring re-checks at COMMIT, which is safe here because the rebuild
-- preserves every `id`, so the references from content_versions and renders
-- stay valid.
PRAGMA defer_foreign_keys=ON;--> statement-breakpoint
DROP INDEX IF EXISTS `content_items_unique_idx`;--> statement-breakpoint
DROP INDEX IF EXISTS `content_items_campaign_idx`;--> statement-breakpoint
CREATE TABLE `__new_content_items` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`touchpoint_key` text NOT NULL,
	`channel` text NOT NULL,
	`variant_key` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`template_key` text,
	`current_version_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
-- Legacy rows collapse onto the single touchpoint the compatibility shim
-- synthesises ("t1"). The variant key must match encodeVariantKey exactly:
-- axis keys sorted, so `sequence` precedes `variant`, and "-" when neither
-- column was set.
INSERT INTO `__new_content_items`
	("id","campaign_id","touchpoint_key","channel","variant_key","status","template_key","current_version_id","created_at")
SELECT
	"id",
	"campaign_id",
	't1',
	CASE "channel"
		WHEN 'maxi_inapp' THEN 'modal'
		WHEN 'mini_inapp' THEN 'push'
		ELSE "channel"
	END,
	CASE
		WHEN "variant_label" IS NULL AND "sequence" IS NULL THEN '-'
		WHEN "variant_label" IS NULL THEN 'sequence=' || "sequence"
		WHEN "sequence" IS NULL THEN 'variant=' || lower("variant_label")
		ELSE 'sequence=' || "sequence" || '|variant=' || lower("variant_label")
	END,
	"status",
	"template_key",
	"current_version_id",
	"created_at"
FROM `content_items`;--> statement-breakpoint
DROP TABLE `content_items`;--> statement-breakpoint
ALTER TABLE `__new_content_items` RENAME TO `content_items`;--> statement-breakpoint
CREATE INDEX `content_items_campaign_idx` ON `content_items` (`campaign_id`);--> statement-breakpoint
CREATE INDEX `content_items_touchpoint_idx` ON `content_items` (`campaign_id`,`touchpoint_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `content_items_unique_idx` ON `content_items` (`campaign_id`,`touchpoint_key`,`channel`,`variant_key`);--> statement-breakpoint
-- Retire the two block kinds the source documents never asked for. JSON1 ships
-- with better-sqlite3. Both are no-ops on any database that only ever held
-- email copy.
--
-- PRE-FLIGHT, before deploying this. Two queries:
--
--   select channel, count(*) from content_items group by 1;
--
--     Any mini_inapp or maxi_inapp rows mean the `slideUp` drop below is
--     actually lossy for you.
--
--   select campaign_id, variant_label, sequence, count(*)
--     from content_items where channel in ('push','mini_inapp')
--     group by 1,2,3 having count(*) > 1;
--
--     mini_inapp collapses onto push, so a campaign holding both at the same
--     variant and sequence collides on the new unique index. The migration
--     rolls back cleanly if so (verified) — but it will not apply until one of
--     the pair is removed.
UPDATE `content_versions`
	SET `payload` = json_set(`payload`, '$.channel', 'push')
	WHERE json_extract(`payload`, '$.channel') = 'mini_inapp';--> statement-breakpoint
-- The one lossy step: a maxi_inapp payload's `slideUp` text cannot be split out
-- into a separate slide_up item in SQL. Nothing is lost where no such rows
-- exist.
UPDATE `content_versions`
	SET `payload` = json_remove(json_set(`payload`, '$.channel', 'modal'), '$.slideUp')
	WHERE json_extract(`payload`, '$.channel') = 'maxi_inapp';
