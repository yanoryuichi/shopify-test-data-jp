CREATE TABLE `audit_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` integer NOT NULL,
	`shop` text,
	`actor` text NOT NULL,
	`actorId` text,
	`action` text NOT NULL,
	`dataType` text NOT NULL,
	`result` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `audit_log_at_idx` ON `audit_log` (`at`);--> statement-breakpoint
CREATE TABLE `webhook_delivery` (
	`webhookId` text PRIMARY KEY NOT NULL,
	`processedAt` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `customer_data_request` ADD `dataUntil` integer;--> statement-breakpoint
ALTER TABLE `generation_job` ADD `lastRunAt` integer;