import {
  Cable,
  Database,
  Feather,
  HardDrive,
  Layers3,
  Network,
  Radio,
  Server,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import type { DatabaseType } from "../../types/domain";

export type ConnectionKind = "database" | "server";

export interface ConnectionTypeEntry {
  id: string;
  label: string;
  kind: ConnectionKind;
  databaseType?: DatabaseType;
  icon: LucideIcon;
  tone: string;
  available: boolean;
  plannedNote?: string;
}

export const databaseMeta: Record<
  DatabaseType,
  { label: string; port: number; user: string; tone: string }
> = {
  mysql: { label: "MySQL", port: 3306, user: "root", tone: "mysql" },
  postgres: { label: "PostgreSQL", port: 5432, user: "postgres", tone: "postgres" },
  sqlite: { label: "SQLite", port: 0, user: "", tone: "sqlite" },
};

export const connectionTypes: ConnectionTypeEntry[] = [
  { id: "mysql", label: "MySQL", kind: "database", databaseType: "mysql", icon: Database, tone: "mysql", available: true },
  { id: "postgres", label: "PostgreSQL", kind: "database", databaseType: "postgres", icon: Database, tone: "postgres", available: true },
  { id: "sqlserver", label: "SQL Server", kind: "database", icon: Layers3, tone: "sqlserver", available: false, plannedNote: "SQL Server 连接尚在规划中" },
  { id: "oracle", label: "Oracle", kind: "database", icon: Database, tone: "oracle", available: false, plannedNote: "Oracle 连接尚在规划中" },
  { id: "sqlite", label: "SQLite", kind: "database", databaseType: "sqlite", icon: Database, tone: "sqlite", available: true },
  { id: "mariadb", label: "MariaDB", kind: "database", icon: Database, tone: "mariadb", available: false, plannedNote: "MariaDB 连接尚在规划中" },
  { id: "mongodb", label: "MongoDB", kind: "database", icon: Layers3, tone: "mongodb", available: false, plannedNote: "MongoDB 连接尚在规划中" },
  { id: "redis", label: "Redis", kind: "database", icon: HardDrive, tone: "redis", available: false, plannedNote: "Redis 连接尚在规划中" },
  { id: "ssh", label: "SSH", kind: "server", icon: Radio, tone: "ssh", available: false, plannedNote: "独立 SSH 终端尚在规划中" },
  { id: "ssh-tunnel", label: "SSH 隧道", kind: "server", icon: Waypoints, tone: "ssh", available: false, plannedNote: "SSH 隧道尚未实现，暂不能建立数据库连接" },
  { id: "rdp", label: "RDP", kind: "server", icon: Server, tone: "rdp", available: false, plannedNote: "RDP 客户端尚在规划中" },
  { id: "telnet", label: "Telnet", kind: "server", icon: Cable, tone: "telnet", available: false, plannedNote: "Telnet 客户端尚在规划中" },
  { id: "serial", label: "串口", kind: "server", icon: Network, tone: "serial", available: false, plannedNote: "串口连接尚在规划中" },
];

export function findConnectionType(id: string): ConnectionTypeEntry | undefined {
  return connectionTypes.find((entry) => entry.id === id);
}

export function supportedDatabaseTypes(): ConnectionTypeEntry[] {
  return connectionTypes.filter((entry) => entry.kind === "database" && entry.available);
}

export function isSupportedDatabaseType(value: string): value is DatabaseType {
  return supportedDatabaseTypes().some((entry) => entry.databaseType === value);
}

export const plannedIcon = Feather;
