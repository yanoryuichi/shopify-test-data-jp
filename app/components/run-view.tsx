import type { ReactNode } from "react";

import {
  adminUrl,
  formatRunTime,
  deletionLabels,
  isRemovedStatus,
  itemStatus,
  kindLabels,
  type DeletionStatus,
  type RunKind,
  type Tone,
} from "../run-status";

// Label and field side by side on wide screens, stacked on narrow ones.
// Polaris reads a value of a container query up to the first parenthesis,
// so responsive values must not use functions such as minmax() or repeat().
const rowColumns = "@container (inline-size > 560px) 200px 1fr, 1fr";

/**
 * A labeled row of a form or of read-only conditions. The visible label is
 * hidden from assistive technology when the field carries its own label.
 */
export function FormRow({
  label,
  width,
  fieldLabelled = true,
  children,
}: {
  label: string;
  /** The widest the field may grow, such as 120px. */
  width?: `${number}px`;
  fieldLabelled?: boolean;
  children: ReactNode;
}) {
  return (
    <s-grid gridTemplateColumns={rowColumns} gap="small-200 base">
      <s-box paddingBlockStart={fieldLabelled ? "small-200" : "none"}>
        <s-text
          type="strong"
          accessibilityVisibility={fieldLabelled ? "hidden" : "visible"}
        >
          {label}
        </s-text>
      </s-box>
      <s-box maxInlineSize={width ?? "none"}>{children}</s-box>
    </s-grid>
  );
}

/** Rows of a form or of conditions, laid out by the width they are given. */
export function FormRows({ children }: { children: ReactNode }) {
  return (
    <s-query-container>
      <s-stack gap="base">{children}</s-stack>
    </s-query-container>
  );
}

/** A read-only condition: a label and its confirmed value. */
export function ConditionRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <FormRow label={label} fieldLabelled={false}>
      {typeof children === "string" ? <s-text>{children}</s-text> : children}
    </FormRow>
  );
}

/** Buttons in a row at the end of their area, the main one first. */
export function Actions({ children }: { children: ReactNode }) {
  return (
    <s-stack
      direction="inline"
      gap="base"
      alignItems="center"
      justifyContent="end"
    >
      {children}
    </s-stack>
  );
}

/**
 * A standard icon shown larger than s-icon allows. s-icon offers only the
 * small and base (20px) sizes, so the icon is scaled; it is decorative and
 * hidden from assistive technology, which reads the text next to it.
 */
export function LargeIcon({
  type,
  tone = "auto",
  size = 32,
}: {
  type: string;
  tone?: Tone | "auto";
  /** Shown size in pixels. */
  size?: number;
}) {
  return (
    <div
      aria-hidden="true"
      style={{ inlineSize: `${size}px`, blockSize: `${size}px` }}
    >
      <div
        style={{
          inlineSize: "20px",
          blockSize: "20px",
          transform: `scale(${size / 20})`,
          transformOrigin: "top left",
        }}
      >
        <s-icon
          type={type as "person"}
          tone={tone === "neutral" ? "auto" : tone}
        />
      </div>
    </div>
  );
}

// Polaris colors success text so dark that it reads as black. Success is
// shown in the success accent of Polaris instead, next to an icon and text
// that also tell it, so it never relies on color alone.
const successColor = "#047b5d";

/** Text in the color of its tone. */
export function ToneText({
  tone,
  children,
}: {
  tone: Tone | "auto";
  children: ReactNode;
}) {
  if (tone === "success")
    return <span style={{ color: successColor }}>{children}</span>;
  return <s-text tone={tone === "neutral" ? "auto" : tone}>{children}</s-text>;
}

/** The state of a run with an icon, so that it does not rely on color. */
export function RunHeading({
  icon,
  tone,
  time,
  children,
}: {
  icon: string;
  tone: Tone;
  /** When the run was accepted, as an ISO string. */
  time?: string | null;
  children: ReactNode;
}) {
  return (
    <s-stack gap="small-200">
      <s-stack direction="inline" gap="small-200" alignItems="center">
        <LargeIcon type={icon} tone={tone} />
        <s-heading fontSize="large-300">
          <ToneText tone={tone}>{children}</ToneText>
        </s-heading>
      </s-stack>
      {time && (
        <s-text color="subdued">
          <time dateTime={time}>{formatRunTime(time)}（日本時間）</time>
        </s-text>
      )}
    </s-stack>
  );
}

export type Metric = { label: string; value: number; tone?: Tone };

/** Key counts of a run, in one row on wide screens. */
export function Metrics({ metrics }: { metrics: Metric[] }) {
  return (
    <s-query-container>
      <s-grid
        gridTemplateColumns={`@container (inline-size > 480px) ${"1fr ".repeat(metrics.length).trim()}, 1fr`}
        gap="base"
      >
        {metrics.map(({ label, value, tone }) => (
          <s-stack key={label} gap="small-200">
            <s-text color="subdued">{label}</s-text>
            {/* Large figures, not headings of the page outline. */}
            <s-heading accessibilityRole="presentation" fontSize="large-400">
              <ToneText tone={tone && value > 0 ? tone : "auto"}>
                {value.toLocaleString("ja-JP")}件
              </ToneText>
            </s-heading>
          </s-stack>
        ))}
      </s-grid>
    </s-query-container>
  );
}

/** Progress based on the resources the run has settled. */
export function ProgressPanel({
  label,
  processed,
  total,
  details,
}: {
  label: string;
  processed: number;
  total: number;
  details: ReactNode;
}) {
  const percent = total ? Math.round((processed / total) * 100) : 0;
  return (
    <s-stack gap="small-200">
      <s-stack direction="inline" gap="base" justifyContent="space-between">
        <s-text type="strong">
          処理済み {processed} / {total} 件
        </s-text>
        <s-text color="subdued">{percent}%</s-text>
      </s-stack>
      <s-progress
        accessibilityLabel={label}
        tone="auto"
        value={processed}
        max={Math.max(total, 1)}
      />
      {details}
    </s-stack>
  );
}

export function StatusBadge({ label, tone }: { label: string; tone: Tone }) {
  const icon =
    tone === "success"
      ? "check-circle"
      : tone === "critical"
        ? "x-circle"
        : tone === "warning"
          ? "alert-triangle"
          : tone === "info"
            ? "in-progress"
            : "";
  return (
    <s-badge tone={tone === "neutral" ? "neutral" : tone} icon={icon}>
      {label}
    </s-badge>
  );
}

type Item = {
  position: number;
  status: string;
  id: string | null;
  label: string | null;
  email?: string | null;
  deletionStatus: DeletionStatus | null;
};

/** Falls back to the recorded ID when the name cannot be read. */
export function itemName(item: Pick<Item, "id" | "label">) {
  return item.label ?? (item.id ? `ID ${item.id.split("/").at(-1)}` : "—");
}

/**
 * The resources of a run with their generation status, and optionally their
 * deletion status. Removed resources have no link into the admin.
 */
export function RunItemsTable({
  kind,
  items,
  active,
  showDeletion = false,
  reasons = {},
}: {
  kind: RunKind;
  items: Item[];
  active: boolean;
  showDeletion?: boolean;
  /** Extra text for a position, such as Shopify's reason for a rejection. */
  reasons?: Record<number, string>;
}) {
  return (
    <s-table>
      <s-table-header-row>
        <s-table-header>No.</s-table-header>
        <s-table-header listSlot="primary">
          {kind === "customers" ? "氏名" : kindLabels[kind]}
        </s-table-header>
        {kind === "customers" && (
          <s-table-header listSlot="labeled">メールアドレス</s-table-header>
        )}
        <s-table-header listSlot="secondary">生成状態</s-table-header>
        {showDeletion && (
          <s-table-header listSlot="labeled">削除状態</s-table-header>
        )}
      </s-table-header-row>
      <s-table-body>
        {items.map((item) => {
          const status = itemStatus(kind, item.status, active);
          const url = isRemovedStatus(item.deletionStatus)
            ? null
            : adminUrl(kind, item.id);
          return (
            <s-table-row key={item.position}>
              <s-table-cell>{item.position}</s-table-cell>
              <s-table-cell>
                {url ? (
                  <s-link
                    href={url}
                    target="_top"
                    accessibilityLabel={`${itemName(item)}をShopify管理画面で開く`}
                  >
                    {itemName(item)}
                  </s-link>
                ) : (
                  itemName(item)
                )}
              </s-table-cell>
              {kind === "customers" && (
                <s-table-cell>{item.email ?? "—"}</s-table-cell>
              )}
              <s-table-cell>
                <s-stack gap="small-200">
                  <StatusBadge {...status} />
                  {reasons[item.position] && (
                    <s-text color="subdued">{reasons[item.position]}</s-text>
                  )}
                </s-stack>
              </s-table-cell>
              {showDeletion && (
                <s-table-cell>
                  {item.deletionStatus ? (
                    <StatusBadge
                      label={deletionLabels[item.deletionStatus]}
                      tone={
                        isRemovedStatus(item.deletionStatus)
                          ? "neutral"
                          : "critical"
                      }
                    />
                  ) : item.id ? (
                    "未削除"
                  ) : (
                    "対象外"
                  )}
                </s-table-cell>
              )}
            </s-table-row>
          );
        })}
      </s-table-body>
    </s-table>
  );
}

/**
 * A white card with its heading inside, as in the design. The heading of
 * s-section is not used, so that it is never shown outside the card; the
 * section keeps its name for assistive technology.
 */
export function Card({
  heading,
  action,
  children,
}: {
  heading: string;
  /** A button at the end of the heading row, such as one opening a dialog. */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <s-section accessibilityLabel={heading}>
      <s-stack gap="base">
        {action ? (
          <s-grid gridTemplateColumns="1fr auto" gap="base" alignItems="center">
            <s-heading fontSize="large-200">{heading}</s-heading>
            {action}
          </s-grid>
        ) : (
          <s-heading fontSize="large-200">{heading}</s-heading>
        )}
        {children}
      </s-stack>
    </s-section>
  );
}
