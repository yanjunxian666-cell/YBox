import { AlertTriangle, Play, X } from "lucide-react";
import { statementLabel } from "./sql-utils";

export interface SqlExecutionConfirmation {
  sql: string;
  statements: string[];
  mode: "execute" | "plan";
}

export function SqlConfirmDialog({
  pending,
  onCancel,
  onConfirm,
}: {
  pending: SqlExecutionConfirmation | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  if (!pending) return null;
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 p-4" role="presentation">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="sql-confirm-title"
        className="w-full max-w-xl overflow-hidden rounded-xl border border-border bg-panel shadow-2xl"
      >
        <div className="flex items-start gap-3 border-b border-border px-5 py-4">
          <div className="rounded-lg bg-warning-soft p-2 text-warning">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 id="sql-confirm-title" className="text-sm font-semibold">
              确认执行修改性 SQL
            </h2>
            <p className="mt-1 text-xs leading-5 text-muted-foreground">
              即将执行 {pending.statements.length} 条语句，可能更改数据库内容或结构。只读连接仍会被后端拒绝。
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="关闭"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <pre className="max-h-72 overflow-auto bg-background p-4 font-mono text-[11px] leading-5 text-foreground">
          {pending.sql}
        </pre>
        <div className="flex items-center justify-between gap-3 border-t border-border px-5 py-3">
          <span className="truncate text-[11px] text-muted-foreground">
            {[...new Set(pending.statements.map(statementLabel))].join(" · ")}
          </span>
          <div className="flex shrink-0 gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="h-8 rounded-md border border-border px-3 text-xs hover:bg-muted"
            >
              取消
            </button>
            <button
              type="button"
              onClick={onConfirm}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-warning px-3 text-xs font-medium text-white hover:opacity-90"
            >
              <Play className="h-3 w-3 fill-current" />确认执行
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

