CREATE TABLE `generation_job` (
	`shop` text NOT NULL,
	`runId` text NOT NULL,
	`kind` text NOT NULL,
	`status` text NOT NULL,
	`mode` text NOT NULL,
	`error` text,
	`queuedAt` integer NOT NULL,
	PRIMARY KEY(`shop`, `runId`)
);
--> statement-breakpoint
CREATE INDEX `generation_job_queue_idx` ON `generation_job` (`status`,`queuedAt`);