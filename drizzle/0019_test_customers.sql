CREATE TABLE `test_customer` (
	`shop` text NOT NULL,
	`customerId` text NOT NULL,
	`registeredAt` integer NOT NULL,
	PRIMARY KEY(`shop`, `customerId`)
);
