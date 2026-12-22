import { Database, HardDrive, Layers3 } from "lucide-react";
import { cn } from "@/lib/utils";

export type ConnectionTone = "mysql" | "mariadb" | "postgres" | "sqlite" | "sqlserver" | "oracle" | "mongodb" | "redis";

const toneStyles: Record<ConnectionTone, string> = {
  mysql: "bg-emerald-500 text-white",
  mariadb: "bg-sky-600 text-white",
  postgres: "bg-sky-500 text-white",
  sqlite: "bg-teal-500 text-white",
  sqlserver: "bg-red-600 text-white",
  oracle: "bg-orange-600 text-white",
  mongodb: "bg-green-600 text-white",
  redis: "bg-rose-500 text-white",
};

const toneIcons = {
  mysql: Database,
  mariadb: Database,
  postgres: Database,
  sqlite: HardDrive,
  sqlserver: Layers3,
  oracle: Database,
  mongodb: Layers3,
  redis: Layers3,
} as const;

export function ConnectionIcon({ type, size = "md", connected, className }: {
  type: ConnectionTone;
  size?: "sm" | "md" | "lg";
  connected?: boolean;
  className?: string;
}) {
  const Icon = toneIcons[type];
  const box = size === "sm" ? "size-[18px] rounded-md" : size === "lg" ? "size-9 rounded-xl" : "size-8 rounded-lg";
  const icon = size === "sm" ? "size-3" : size === "lg" ? "size-[18px]" : "size-4";
  return (
    <span className={cn("relative flex shrink-0 items-center justify-center", box, toneStyles[type], className)} aria-hidden="true">
      <Icon className={icon} strokeWidth={2.2} />
      {connected !== undefined && (
        <span
          className={cn(
            "absolute -right-0.5 -bottom-0.5 rounded-full border-2 border-panel",
            size === "sm" ? "size-2" : "size-2.5",
            connected ? "bg-emerald-500" : "bg-zinc-300 dark:bg-zinc-600",
          )}
          title={connected ? "已连接" : "未连接"}
        />
      )}
    </span>
  );
}
