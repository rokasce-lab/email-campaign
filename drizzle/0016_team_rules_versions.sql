CREATE TABLE `team_rules_versions` (
	`version_no` integer PRIMARY KEY NOT NULL,
	`rules` text NOT NULL,
	`summary` text NOT NULL,
	`created_by` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
