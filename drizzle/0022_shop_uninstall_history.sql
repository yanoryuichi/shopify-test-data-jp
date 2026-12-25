PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_shop_uninstall` (
	`shop` text NOT NULL,
	`uninstalledAt` integer NOT NULL,
	PRIMARY KEY(`shop`, `uninstalledAt`)
);
--> statement-breakpoint
INSERT INTO `__new_shop_uninstall`("shop", "uninstalledAt") SELECT "shop", "uninstalledAt" FROM `shop_uninstall`;--> statement-breakpoint
DROP TABLE `shop_uninstall`;--> statement-breakpoint
ALTER TABLE `__new_shop_uninstall` RENAME TO `shop_uninstall`;--> statement-breakpoint
PRAGMA foreign_keys=ON;