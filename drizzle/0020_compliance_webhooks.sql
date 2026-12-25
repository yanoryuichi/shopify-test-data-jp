CREATE TABLE `customer_data_request` (
	`shop` text NOT NULL,
	`requestId` text NOT NULL,
	`receivedAt` integer NOT NULL,
	`customerId` text,
	`email` text,
	`orderIds` text,
	`emailMatches` text,
	`heldData` text,
	`eraseBy` integer,
	`shopRedacted` integer DEFAULT false NOT NULL,
	`completedAt` integer,
	`erasedAt` integer,
	PRIMARY KEY(`shop`, `requestId`)
);
--> statement-breakpoint
CREATE TABLE `shop_uninstall` (
	`shop` text PRIMARY KEY NOT NULL,
	`uninstalledAt` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `generation_job` ADD `sourceOrderId` text;--> statement-breakpoint
ALTER TABLE `generation_job` ADD `sourceCustomerId` text;--> statement-breakpoint
ALTER TABLE `session` ADD `updatedAt` integer;