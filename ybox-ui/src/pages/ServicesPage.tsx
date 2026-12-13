import { invoke } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Box, Database, HardDrive, RefreshCw, TerminalSquare } from "lucide-react";
import { isTauri } from "../services/tauri";
import { Button } from "../components/ui/Button";

interface LocalService {
  id: string;
  version: string | null;
  message: string | null;
}

const services = [
  { id: "docker", label: "Docker", command: "docker", icon: Box, description: "容器和日志" },
  { id: "ssh", label: "OpenSSH", command: "ssh", icon: TerminalSquare, description: "远程终端、SFTP 和 SSH 转发" },
  { id: "mysql", label: "MySQL 客户端", command: "mysql", icon: Database, description: "MySQL 命令行客户端" },
  { id: "postgres", label: "PostgreSQL 客户端", command: "psql", icon: Database, description: "PostgreSQL 命令行客户端" },
  { id: "sqlite", label: "SQLite CLI", command: "sqlite3", icon: HardDrive, description: "SQLite 命令行客户端" },
];

export function ServicesPage({ onOpenDocker }: { onOpenDocker: () => void }) {
  const native = isTauri();
  const query = useQuery({
    queryKey: ["local-services"],
    queryFn: () => invoke<LocalService[]>("inspect_local_services"),
    enabled: native,
    refetchOnWindowFocus: false,
  });

  return (
    <div className="h-full overflow-auto">
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
        <div>
          <h1 className="text-base font-semibold">本机软件服务</h1>
          <p className="mt-1 text-xs text-muted-foreground">检测系统 PATH 中的开发工具和客户端版本。</p>
        </div>
        <Button onClick={() => void query.refetch()} disabled={!native || query.isFetching}>
          <RefreshCw className={`size-3.5 ${query.isFetching ? "animate-spin" : ""}`} />刷新检测
        </Button>
      </header>
      {query.error && <p role="alert" className="border-b border-danger/20 bg-danger-soft px-5 py-2 text-xs text-danger">{String(query.error)}</p>}
      <div className="divide-y divide-border">
        {services.map(({ id, label, command, icon: Icon, description }) => {
          const status = query.data?.find((service) => service.id === id);
          return (
            <div key={id} className="flex min-h-20 flex-wrap items-center gap-3 px-5 py-3">
              <div className="grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-panel-subtle text-muted-foreground"><Icon className="size-4" /></div>
              <div className="min-w-[125px] flex-1">
                <h2 className="text-[13px] font-medium">{label}</h2>
                <p className="mt-1 text-[11px] text-muted-foreground">{description} · <code>{command}</code></p>
              </div>
              <div className="min-w-[140px] text-xs">
                {status?.version ? (
                  <span className="inline-flex max-w-64 items-baseline gap-1.5 text-success"><span className="size-1.5 shrink-0 rounded-full bg-success" /><span className="break-words">{status.version}</span></span>
                ) : (
                  <span className="text-muted-foreground">{!native ? "桌面版可检测" : query.isFetching ? "检测中…" : status?.message ?? "未检测"}</span>
                )}
              </div>
              {id === "docker" && <Button variant="ghost" onClick={onOpenDocker}>容器管理<ArrowUpRight className="size-3.5" /></Button>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
