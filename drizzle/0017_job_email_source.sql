ALTER TABLE `generation_job` ADD `emailSource` text;--> statement-breakpoint
-- Runs that still hold or had erased the alias address used aliases. Others
-- recorded before this column cannot be told apart and stay unknown.
UPDATE `generation_job` SET `emailSource` = 'alias' WHERE `kind` = 'customers' AND (`baseEmail` IS NOT NULL OR `baseEmailErased` = 1);
