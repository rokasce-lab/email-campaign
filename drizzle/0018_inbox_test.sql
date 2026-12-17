CREATE TABLE `inbox_test_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`run_id` text NOT NULL,
	`position` integer NOT NULL,
	`subject` text NOT NULL,
	`preheader` text NOT NULL,
	`recipient_label` text NOT NULL,
	`external_id` text NOT NULL,
	`email` text NOT NULL,
	`state` text DEFAULT 'queued' NOT NULL,
	`reason` text,
	`dispatch_id` text,
	`attempted_at` integer,
	`placement` text DEFAULT 'not_checked' NOT NULL,
	`note` text,
	`placed_by` text,
	`placed_at` integer,
	FOREIGN KEY (`run_id`) REFERENCES `inbox_test_runs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`placed_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `inbox_test_messages_position_idx` ON `inbox_test_messages` (`run_id`,`position`);--> statement-breakpoint
CREATE TABLE `inbox_test_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`campaign_id` text NOT NULL,
	`request_id` text NOT NULL,
	`content_item_id` text NOT NULL,
	`email_label` text NOT NULL,
	`html_hash` text NOT NULL,
	`workspace` text NOT NULL,
	`sent_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`campaign_id`) REFERENCES `campaigns`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`sent_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `inbox_test_runs_request_id_unique` ON `inbox_test_runs` (`request_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `inbox_test_runs_open_idx` ON `inbox_test_runs` (`campaign_id`) WHERE finished_at is null;
