import { ArrowRight, Plus, SquarePen } from "lucide-react";
import { Button } from "../components/ui/Button";
import { ConnectionIcon, type ConnectionTone } from "../components/connections/ConnectionIcon";

export interface WorkbenchTarget {
  kind: "sql" | "redis";
  id: string;
  name: string;
  address: string;
  tone: ConnectionTone;
  connected: boolean;
}

export function HomePage({
  target,
  connecting,
  onConnect,
  onEdit,
  onNewConnection,
}: {
  target?: WorkbenchTarget;
  connecting?: boolean;
  onConnect: (target: WorkbenchTarget) => void | Promise<void>;
  onEdit: (target: WorkbenchTarget) => void;
  onNewConnection: () => void;
}) {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center overflow-auto bg-panel px-6 py-10">
      <div className="flex w-full max-w-[420px] flex-col items-center text-center">
        <svg viewBox="0 0 200 120" className="h-[118px] w-[200px] text-foreground" aria-hidden="true">
          <circle cx="100" cy="60" r="46" fill="var(--panel-subtle)" />
          <path d="M28 52 H48 L58 42" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <circle cx="26" cy="52" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <path d="M34 76 H50 L60 66" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <circle cx="32" cy="76" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <path d="M140 42 L150 32 H176" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <circle cx="178" cy="32" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <path d="M140 66 L152 78 H172" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <circle cx="174" cy="78" r="2.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <path d="M74 34 V72 A26 8 0 0 0 126 72 V34" fill="var(--panel)" stroke="currentColor" strokeWidth="1.5" />
          <ellipse cx="100" cy="34" rx="26" ry="8" fill="var(--panel)" stroke="currentColor" strokeWidth="1.5" />
          <path d="M74 46 A26 8 0 0 0 126 46" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <path d="M74 58 A26 8 0 0 0 126 58" fill="none" stroke="currentColor" strokeWidth="1.2" />
          <line x1="88" y1="66" x2="94" y2="66" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          <rect x="112" y="70" width="30" height="22" rx="6" fill="var(--panel)" stroke="currentColor" strokeWidth="1.5" />
          <text x="127" y="85" textAnchor="middle" fontSize="11" fontFamily="monospace" fontWeight="700" fill="currentColor">&lt;/&gt;</text>
        </svg>
        <h1 className="mt-5 text-[22px] font-bold tracking-tight">数据库工作台</h1>
        <p className="mt-1.5 text-xs text-muted-foreground">选择左侧连接，开始浏览和管理数据</p>

        {target ? (
          <div className="mt-6 flex w-full items-center gap-3 rounded-2xl border border-border bg-panel p-4 text-left shadow-[0_8px_24px_-12px_rgba(15,23,42,0.18)]">
            <ConnectionIcon type={target.tone} size="lg" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-semibold leading-5">{target.name}</div>
              <div className="mt-0.5 truncate font-mono text-[11px] leading-4 text-muted-foreground">{target.address}</div>
            </div>
            <Button
              variant="default"
              size="md"
              className="h-9 shrink-0 rounded-lg px-4"
              disabled={connecting}
              onClick={() => void onConnect(target)}
            >
              {connecting ? "连接中…" : target.connected ? "打开" : "连接"}
              <ArrowRight className="size-3.5" />
            </Button>
          </div>
        ) : (
          <div className="mt-6 w-full rounded-2xl border border-dashed border-border bg-panel-subtle/50 px-5 py-6 text-xs leading-5 text-muted-foreground">
            还没有保存的连接，点击下方“新建连接”开始。
          </div>
        )}

        <div className="mt-4 flex items-center gap-6 text-xs text-muted-foreground">
          {target && (
            <button
              type="button"
              onClick={() => onEdit(target)}
              className="inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 transition-colors hover:text-foreground"
            >
              <SquarePen className="size-3.5" />编辑连接
            </button>
          )}
          <button
            type="button"
            onClick={onNewConnection}
            className="inline-flex items-center gap-1.5 rounded-md px-1 py-0.5 transition-colors hover:text-foreground"
          >
            <Plus className="size-3.5" />新建连接
          </button>
        </div>
      </div>
    </div>
  );
}
