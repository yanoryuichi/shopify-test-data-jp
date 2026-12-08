ALTER TABLE `generation_job` ADD `customAttributes` text;--> statement-breakpoint
ALTER TABLE `generation_job` ADD `customAttributesErased` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `generation_job` ADD `shippingAddress` text;--> statement-breakpoint
ALTER TABLE `generation_job` ADD `shippingLine` text;