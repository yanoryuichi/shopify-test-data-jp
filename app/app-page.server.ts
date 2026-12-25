import type { HeadersFunction } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";

import { developmentStoreLoader } from "./development-store-access.server";

/** The loader of a page that shows no data of its own. */
export const loader = developmentStoreLoader(() => null);

export const headers: HeadersFunction = (args) => boundary.headers(args);
