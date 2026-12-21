CREATE TABLE `braze_results` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`workspace` text NOT NULL,
	`workspace_name` text NOT NULL,
	`canvas_id` text NOT NULL,
	`read_at` integer NOT NULL,
	`summary` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `braze_results_campaign_read_idx` ON `braze_results` (`campaign_id`,`read_at`);
