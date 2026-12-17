CREATE TABLE `braze_blocks` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`workspace` text NOT NULL,
	`block_id` text NOT NULL,
	`block_name` text NOT NULL,
	`content_hash` text NOT NULL,
	`uploaded_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `braze_blocks_campaign_workspace_idx` ON `braze_blocks` (`campaign_id`,`workspace`);
--> statement-breakpoint
CREATE TABLE `braze_canvases` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`workspace` text NOT NULL,
	`canvas_id` text NOT NULL,
	`canvas_name` text NOT NULL,
	`linked_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `braze_canvases_campaign_workspace_idx` ON `braze_canvases` (`campaign_id`,`workspace`);
