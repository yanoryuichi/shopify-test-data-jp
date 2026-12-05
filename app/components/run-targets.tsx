type Target = {
  position: number;
  label: string;
  deletionStatus: string | null;
};

export function RunTargets({ targets }: { targets: Target[] }) {
  return (
    <s-unordered-list>
      {targets.map(({ position, label, deletionStatus }) => (
        <s-list-item key={position}>
          {label}
          {(deletionStatus === "deleted" || deletionStatus === "absent") &&
            "（削除済み）"}
        </s-list-item>
      ))}
    </s-unordered-list>
  );
}
