CREATE TABLE `generated_order` (
	`shop` text NOT NULL,
	`runId` text NOT NULL,
	`position` integer NOT NULL,
	`orderId` text,
	`attemptedAt` integer,
	`status` text NOT NULL,
	PRIMARY KEY(`shop`, `runId`, `position`)
);
--> statement-breakpoint
CREATE INDEX `generated_order_shop_attempt_idx` ON `generated_order` (`shop`,`attemptedAt`);