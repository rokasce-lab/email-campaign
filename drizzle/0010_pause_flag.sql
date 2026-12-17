ALTER TABLE `campaigns` ADD `paused_at` integer;--> statement-breakpoint
ALTER TABLE `campaigns` ADD `paused_by` text REFERENCES users(id);--> statement-breakpoint
UPDATE `campaigns` SET
  `status` = CASE WHEN `p`.`from_step` IN ('DETAILS', 'VISUALS', 'PREVIEW', 'COPY_REVIEW', 'OUTPUT') THEN `p`.`from_step` ELSE 'DETAILS' END,
  `paused_at` = `p`.`created_at`,
  `paused_by` = (SELECT `id` FROM `users` WHERE `id` = `p`.`actor_id`)
FROM (
  SELECT `campaign_id`, json_extract(`payload`, '$.from') AS `from_step`, `created_at`, `actor_id`,
    row_number() OVER (PARTITION BY `campaign_id` ORDER BY `id` DESC) AS `n`
  FROM `events`
  WHERE `type` = 'campaign.transition' AND json_extract(`payload`, '$.to') = 'PAUSED'
) AS `p`
WHERE `campaigns`.`status` = 'PAUSED' AND `p`.`campaign_id` = `campaigns`.`id` AND `p`.`n` = 1;
--> statement-breakpoint
UPDATE `campaigns` SET `status` = 'DETAILS', `paused_at` = CAST(strftime('%s', 'now') AS integer)
WHERE `status` = 'PAUSED';
--> statement-breakpoint
UPDATE `campaigns` SET `status` = 'COPY_REVIEW'
WHERE `paused_at` IS NOT NULL AND `status` = 'OUTPUT'
  AND NOT EXISTS (SELECT 1 FROM `approvals` WHERE `campaign_id` = `campaigns`.`id` AND `gate` = 'copy' AND `voided_at` IS NULL);
--> statement-breakpoint
UPDATE `campaigns` SET `status` = 'DETAILS'
WHERE `paused_at` IS NOT NULL AND `status` IN ('VISUALS', 'PREVIEW', 'COPY_REVIEW', 'OUTPUT')
  AND NOT EXISTS (SELECT 1 FROM `approvals` WHERE `campaign_id` = `campaigns`.`id` AND `gate` = 'brief' AND `voided_at` IS NULL);
