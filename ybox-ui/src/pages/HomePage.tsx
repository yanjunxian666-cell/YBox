import { useState } from "react";
import { Plus, Search } from "lucide-react";
import { ConnectionList } from "../components/connections/ConnectionList";
import { HomeDashboard } from "../components/home/HomeDashboard";
import { Button } from "../components/ui/Button";
import type { RecentTable, SavedConnection, SqlHistoryEntry } from "../types/domain";

export function HomePage({
  onNewConnection,
  onEditConnection,
  onOpenConnection,
  onOpenRecentTable,
  onOpenSqlEntry,
  onNewQuery,
  onOpenTesting,
  onOpenOperations,
  onOpenToolbox,
}: {
  onNewConnection: () => void;
  onEditConnection: (connection: SavedConnection) => void;
  onOpenConnection: () => void;
  onOpenRecentTable: (recent: RecentTable) => void;
  onOpenSqlEntry: (entry: SqlHistoryEntry) => void;
  onNewQuery: () => void;
  onOpenTesting: () => void;
  onOpenOperations: () => void;
  onOpenToolbox: () => void;
}) {
  const [filter, setFilter] = useState("");

  return (
    <div className="@container flex h-full min-h-0 w-full min-w-0">
      <section className="flex h-full min-h-0 w-full max-w-xl min-w-0 flex-col @min-[760px]:w-[340px] @min-[760px]:max-w-none @min-[760px]:shrink-0 @min-[760px]:border-r @min-[760px]:border-border">
        <header className="flex flex-wrap items-center justify-between gap-2 px-4 pt-5 pb-3.5">
          <h1 className="text-[19px] font-semibold tracking-tight">我的连接</h1>
          <Button variant="default" onClick={onNewConnection}><Plus className="size-4" />新建</Button>
        </header>
        <div className="relative mx-4 mb-2">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 size-3.5 text-muted-foreground" />
          <input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            aria-label="搜索数据库连接"
            placeholder="搜索连接"
            className="h-8 w-full rounded-lg border border-border bg-panel pr-2 pl-8 text-xs placeholder:text-muted-foreground"
          />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <ConnectionList onEdit={onEditConnection} onOpen={onOpenConnection} filter={filter} />
        </div>
      </section>

      <div className="hidden min-h-0 min-w-0 flex-1 overflow-y-auto px-5 py-5 @min-[760px]:block">
        <HomeDashboard
          onOpenRecentTable={onOpenRecentTable}
          onOpenSqlEntry={onOpenSqlEntry}
          onNewQuery={onNewQuery}
          onOpenTesting={onOpenTesting}
          onOpenOperations={onOpenOperations}
          onOpenToolbox={onOpenToolbox}
        />
      </div>
    </div>
  );
}
