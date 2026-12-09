CREATE TABLE `generated_product` (
	`shop` text NOT NULL,
	`runId` text NOT NULL,
	`createdAt` integer NOT NULL,
	`productId` text,
	`deletionStatus` text,
	`deletedAt` integer,
	`rejection` text,
	`attemptedAt` integer,
	`status` text NOT NULL,
	PRIMARY KEY(`shop`, `runId`)
);
--> statement-breakpoint
ALTER TABLE `generation_job` ADD `productTitle` text;--> statement-breakpoint
ALTER TABLE `generation_job` ADD `productPrice` text;--> statement-breakpoint
ALTER TABLE `generation_job` ADD `currencyCode` text;