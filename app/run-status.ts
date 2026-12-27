// Labels and summaries of generation runs, shared by the generation pages
// and the history. The meaning of each status is defined by the services.

export type RunKind = "customers" | "orders" | "products";
export type JobStatus =
  "pending" | "running" | "completed" | "partial_failed" | "failed";
export type DeletionStatus =
  "deleted" | "absent" | "blocked" | "rejected" | "unknown";
export type Tone = "success" | "info" | "warning" | "critical" | "neutral";

export const kindLabels: Record<RunKind, string> = {
  customers: "顧客",
  orders: "注文",
  products: "商品",
};

export const kindIcons = {
  customers: "person",
  orders: "cart",
  products: "product",
} as const;

export const isActiveStatus = (status: JobStatus | null | undefined) =>
  status === "pending" || status === "running";

type ItemStatus = { label: string; activeLabel?: string; tone: Tone };

// Per resource. "In flight" statuses read as unknown once the job stopped.
const itemStatuses: Record<RunKind, Record<string, ItemStatus>> = {
  customers: {
    pending: { label: "未処理", tone: "neutral" },
    creating: {
      label: "顧客作成の結果不明",
      activeLabel: "顧客を作成中",
      tone: "warning",
    },
    create_failed: { label: "顧客作成失敗", tone: "critical" },
    address_pending: {
      label: "顧客のみ作成済み",
      activeLabel: "住所の登録待ち",
      tone: "warning",
    },
    addressing: {
      label: "住所登録の結果不明",
      activeLabel: "住所を登録中",
      tone: "warning",
    },
    address_failed: { label: "顧客のみ作成済み", tone: "warning" },
    address_unknown: { label: "住所登録の結果不明", tone: "warning" },
    completed: { label: "住所登録済み", tone: "success" },
  },
  orders: {
    pending: { label: "未処理", tone: "neutral" },
    creating: {
      label: "作成の結果不明",
      activeLabel: "作成中",
      tone: "warning",
    },
    create_failed: { label: "作成失敗", tone: "critical" },
    completed: { label: "作成済み", tone: "success" },
  },
  products: {
    pending: { label: "未処理", tone: "neutral" },
    creating: {
      label: "商品作成の結果不明",
      activeLabel: "商品を作成中",
      tone: "warning",
    },
    create_failed: { label: "商品作成失敗", tone: "critical" },
    media_processing: {
      label: "商品作成済み・画像を確認できず",
      activeLabel: "商品作成済み・画像を処理中",
      tone: "warning",
    },
    media_failed: { label: "商品作成済み・画像処理失敗", tone: "warning" },
    media_timeout: {
      label: "商品作成済み・画像を時間内に確認できず",
      tone: "warning",
    },
    completed: { label: "商品作成済み・画像登録済み", tone: "success" },
  },
};

export function itemStatus(kind: RunKind, status: string, active: boolean) {
  const found = itemStatuses[kind][status] ?? {
    label: "状態を確認できません",
    tone: "warning" as const,
  };
  return {
    label: (active && found.activeLabel) || found.label,
    tone: active && found.activeLabel ? ("info" as const) : found.tone,
  };
}

// Statuses that are still waiting for, or in the middle of, a request.
const unsettled: Record<RunKind, string[]> = {
  customers: ["pending", "creating", "address_pending", "addressing"],
  orders: ["pending", "creating"],
  products: ["pending", "creating", "media_processing"],
};
const succeeded: Record<RunKind, string[]> = {
  customers: ["completed"],
  orders: ["completed"],
  products: ["completed"],
};

/**
 * Progress of a run from the statuses of its resources. Resources are
 * processed only once settled: an attempt in flight is not counted as done.
 */
export function runProgress(kind: RunKind, statuses: string[]) {
  const total = statuses.length;
  const pending = statuses.filter((status) => status === "pending").length;
  const inProgress = statuses.filter(
    (status) => status !== "pending" && unsettled[kind].includes(status),
  ).length;
  const done = statuses.filter((status) =>
    succeeded[kind].includes(status),
  ).length;
  return {
    total,
    processed: total - pending - inProgress,
    succeeded: done,
    inProgress,
    pending,
  };
}

/**
 * The counts of a run in its details. While it runs, resources not yet done
 * are shown as in progress or not processed, never as failed; only settled
 * ones that did not succeed count as failed or to be checked.
 */
export function runCounts({
  kind,
  statuses,
  active,
  total,
  completed,
}: {
  kind: RunKind;
  statuses: string[];
  active: boolean;
  /** Totals the server summarized, used once the run stopped. */
  total: number;
  completed: number;
}) {
  if (!active)
    return [
      { label: "生成依頼", value: total },
      { label: "成功", value: completed },
      { label: "失敗・要確認", value: total - completed },
    ].filter(({ label, value }) => value > 0 || label !== "失敗・要確認");
  const progress = runProgress(kind, statuses);
  return [
    { label: "生成依頼", value: progress.total },
    { label: "成功", value: progress.succeeded },
    { label: "処理中", value: progress.inProgress },
    { label: "未処理", value: progress.pending },
    { label: "失敗・要確認", value: progress.processed - progress.succeeded },
  ].filter(
    ({ label, value }) => value > 0 || label === "生成依頼" || label === "成功",
  );
}

/**
 * What a deletion confirmation shows and submits, copied when it opens: the
 * listed targets stay those of its confirmation while the details refresh.
 * The server still rejects the confirmation if the targets changed since.
 */
export function pinConfirmation<Item extends { position: number }>(
  deletable: { count: number; confirmation: string; positions: number[] },
  items: Item[],
) {
  const positions = new Set(deletable.positions);
  return {
    count: deletable.count,
    confirmation: deletable.confirmation,
    targets: items
      .filter(({ position }) => positions.has(position))
      .map((item) => ({ ...item })),
  };
}

export const jobStatusLabels: Record<JobStatus, string> = {
  pending: "実行待ち",
  running: "処理中",
  completed: "完了",
  partial_failed: "一部失敗",
  failed: "失敗",
};

/**
 * The overall state shown at the top of a result. A finished job with
 * resources whose result is unknown is never shown as completed.
 */
export function runState({
  status,
  error,
  unknown,
}: {
  status: JobStatus | null;
  error: string | null;
  unknown: number;
}): { label: string; tone: Tone; icon: string } {
  if (status === "pending")
    return { label: "実行待ち", tone: "neutral", icon: "clock" };
  if (status === "running")
    return { label: "処理中", tone: "info", icon: "in-progress" };
  if (error) return { label: "停止", tone: "critical", icon: "alert-octagon" };
  if (unknown > 0)
    return { label: "結果不明あり", tone: "warning", icon: "question-circle" };
  if (status === "completed")
    return { label: "完了", tone: "success", icon: "check-circle" };
  if (status === "partial_failed")
    return { label: "一部失敗", tone: "warning", icon: "alert-triangle" };
  return { label: "失敗", tone: "critical", icon: "x-circle" };
}

/** The state of a run's recorded resources in Shopify after deletions. */
export function cleanupState(cleanup: {
  total: number;
  removed: number;
  unresolved: number;
}): { label: string; tone: Tone } | null {
  if (cleanup.total === 0) return null;
  if (cleanup.removed === cleanup.total)
    return { label: "削除済み", tone: "neutral" };
  if (cleanup.unresolved > 0)
    return { label: "削除できない対象あり", tone: "critical" };
  if (cleanup.removed > 0) return { label: "一部削除", tone: "warning" };
  return { label: "未削除", tone: "neutral" };
}

export const deletionLabels: Record<DeletionStatus, string> = {
  absent: "Shopifyで削除済み",
  deleted: "削除済み",
  blocked: "削除条件を満たしていません",
  rejected: "Shopifyが削除を拒否しました",
  unknown: "削除可否または結果を確認できませんでした",
};

/** What to do about customers that were not deleted ("blocked"). */
export const blockedCustomerHint =
  "「削除条件を満たしていません」と表示された顧客には、テスト注文が残っている場合があります。先に関連する注文を生成履歴から削除してから、もう一度削除してください。生成履歴で関連する注文を確認できない場合は、Shopify管理画面で注文の有無を確認してください。";

export const isRemovedStatus = (status: DeletionStatus | null) =>
  status === "deleted" || status === "absent";

// Shown in the history; the generation pages have longer messages.
export const jobErrorSummaries: Record<string, string> = {
  store_access: "開発ストアであることを確認できませんでした。",
  customer_access: "顧客データへのアクセスを確認できませんでした。",
  session: "Shopifyの認証を確認できませんでした。",
  processing: "処理を続行できませんでした。",
  throttled: "Shopify APIの利用制限に達しました。",
  order_access: "注文生成に必要なアクセス権限を確認できませんでした。",
  missing_customer: "利用できる生成済み顧客がいません。",
  selected_customer: "指定したテスト顧客を利用できませんでした。",
  customer_address: "テスト顧客に住所が登録されていませんでした。",
  address_restore: "テスト顧客の既定の住所を元に戻せませんでした。",
  missing_variant: "利用できる商品バリエーションがありません。",
  line_item_unavailable:
    "指定した商品バリエーションの一部を利用できなくなりました。",
  line_item_changed: "指定した商品の価格などが確認時から変わりました。",
  uninstalled: "アプリのアンインストールにより停止しました。",
  customer_redacted: "顧客データの消去要求により停止しました。",
  inputs_erased: "入力内容を消去したため、未作成の注文の生成を再開できません。",
  email_erased: "受信先メールアドレスを消去したため、再開できません。",
  product_access: "商品生成に必要なアクセス権限を確認できませんでした。",
  product_currency:
    "ストアの通貨が入力時から変わったため、作成しませんでした。",
};

const adminPaths: Record<RunKind, string> = {
  customers: "customers",
  orders: "orders",
  products: "products",
};

/** A link into the Shopify admin for a recorded resource ID. */
export function adminUrl(kind: RunKind, id: string | null) {
  const number = id?.match(/\/([0-9]+)$/)?.[1];
  return number ? `shopify://admin/${adminPaths[kind]}/${number}` : null;
}

const dateFormat = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Asia/Tokyo",
});

/** Formats a time such as `2026/12/12 01:51` in Japan time. */
export const formatRunTime = (iso: string) => dateFormat.format(new Date(iso));
