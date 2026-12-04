CREATE TABLE `generated_customer` (
	`shop` text NOT NULL,
	`runId` text NOT NULL,
	`position` integer NOT NULL,
	`createdAt` integer NOT NULL,
	`customerId` text,
	`status` text NOT NULL,
	PRIMARY KEY(`shop`, `runId`, `position`)
);
