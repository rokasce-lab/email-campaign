ALTER TABLE `ai_generations` ADD `team_rules_version` integer;--> statement-breakpoint
ALTER TABLE `rule_exceptions` ADD `finding_key` text;--> statement-breakpoint
ALTER TABLE `rule_exceptions` ADD `step` text;
