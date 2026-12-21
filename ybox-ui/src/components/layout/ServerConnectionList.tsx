import { Server, SquareTerminal } from "lucide-react";
import { cn } from "@/lib/utils";
import { protocols, type Profile } from "@/features/operations/profiles";

export function ServerConnectionList({
  servers,
  visibleServers,
  selectedId,
  onSelect,
  onOpen,
  onManage,
}: {
  servers: Profile[];
  visibleServers: Profile[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onOpen?: (server: Profile, action: "select" | "terminal") => void;
  onManage?: () => void;
}) {
  return (
    <div className="mt-3 border-t border-border pt-2">
      <div className="flex items-center justify-between px-2 pb-1 text-caption">
        <span className="font-semibold text-foreground">服务器 · {servers.length}</span>
        {onManage && (
          <button
            type="button"
            onClick={onManage}
            className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            管理
          </button>
        )}
      </div>
      {visibleServers.length ? (
        <div className="space-y-0.5">
          {visibleServers.map((server) => {
            const selectedRow = selectedId === server.id;
            const address = `${server.host}${server.protocol === "serial" ? "" : `:${server.port}`}`;
            return (
              <div
                key={server.id}
                className={cn(
                  "group flex items-center gap-0.5 rounded-xl border p-1.5 pr-1 transition-colors",
                  selectedRow ? "border-border bg-gradient-to-b from-muted/60 to-muted/30 shadow-xs" : "border-transparent hover:bg-muted/40",
                )}
              >
                <button
                  type="button"
                  aria-label={`选择服务器 ${server.name}`}
                  aria-pressed={selectedRow}
                  title={`${server.name} · ${protocols[server.protocol]} · ${address} · 单击查看，双击打开终端`}
                  onClick={() => {
                    onSelect(server.id);
                    onOpen?.(server, "select");
                  }}
                  onDoubleClick={() => {
                    onSelect(server.id);
                    onOpen?.(server, "terminal");
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-1 py-0.5 text-left"
                >
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-panel-subtle text-muted-foreground">
                    <Server className="size-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium leading-4">{server.name}</span>
                      {server.protocol && server.protocol !== "ssh" && (
                        <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-[10px] leading-none text-muted-foreground">
                          {protocols[server.protocol]}
                        </span>
                      )}
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-caption leading-4 text-muted-foreground">
                      {server.username ? `${server.username}@` : ""}{address}
                    </span>
                  </span>
                </button>
                {onOpen && (
                  <button
                    type="button"
                    aria-label={`打开服务器 ${server.name} 终端`}
                    title="打开终端"
                    onClick={() => {
                      onSelect(server.id);
                      onOpen(server, "terminal");
                    }}
                    className="grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                  >
                    <SquareTerminal className="size-3.5" />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="px-2 py-2 text-center text-caption leading-5 text-muted-foreground">
          {servers.length ? "没有匹配的服务器" : "暂无服务器连接"}
        </p>
      )}
    </div>
  );
}
