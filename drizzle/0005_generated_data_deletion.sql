ALTER TABLE `generated_customer` ADD `deletionStatus` text;--> statement-breakpoint
ALTER TABLE `generated_customer` ADD `deletedAt` integer;--> statement-breakpoint
ALTER TABLE `generated_order` ADD `deletionStatus` text;--> statement-breakpoint
ALTER TABLE `generated_order` ADD `deletedAt` integer;