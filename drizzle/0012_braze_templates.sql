CREATE TABLE `braze_templates` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`content_item_id` text NOT NULL,
	`workspace` text NOT NULL,
	`template_id` text NOT NULL,
	`template_name` text NOT NULL,
	`html_hash` text NOT NULL,
	`uploaded_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`content_item_id`) REFERENCES `content_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `braze_templates_item_workspace_idx` ON `braze_templates` (`content_item_id`,`workspace`);
