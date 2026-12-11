import type { ReactNode } from "react";
import { LargeIcon } from "./run-view";

/**
 * A page of the app with its title shown large in the content, as in the
 * design. The admin title bar shows the app name; a heading on s-page
 * would only add a small breadcrumb there.
 */
export function AppPage({
  title,
  icon,
  children,
}: {
  title: string;
  /** The icon of the page, as on the home page. */
  icon?: string;
  children: ReactNode;
}) {
  return (
    <s-page>
      <s-stack gap="base">
        <s-stack direction="inline" gap="small-100" alignItems="center">
          {icon && <LargeIcon type={icon} size={32} />}
          <s-heading fontSize="large-400">{title}</s-heading>
        </s-stack>
        {children}
      </s-stack>
    </s-page>
  );
}
