import {
  Boxes,
  Cable,
  Database,
  HardDrive,
  Layers3,
  Network,
  Radio,
  Server,
  Waypoints,
  type LucideIcon,
} from "lucide-react";
import type { DatabaseType } from "@/types/domain";

export type ConnectionKind = "database" | "server";

export type ServerProtocol = "ssh" | "tunnel" | "rdp" | "telnet" | "serial";

export interface ConnectionTypeEntry {
  id: string;
  label: string;
  kind: ConnectionKind;
  databaseType?: DatabaseType;
  protocol?: ServerProtocol;
  icon: LucideIcon;
  tone: string;
  available: boolean;
  hint?: string;
  plannedNote?: string;
}

export const databaseMeta: Record<
  DatabaseType,
  { label: string; port: number; user: string; tone: string; hint: string }
> = {
  mysql: { label: "MySQL", port: 3306, user: "root", tone: "mysql", hint: "通过主机与端口连接" },
  mariadb: { label: "MariaDB", port: 3306, user: "root", tone: "mariadb", hint: "MySQL 兼容协议" },
  postgres: { label: "PostgreSQL", port: 5432, user: "postgres", tone: "postgres", hint: "通过主机与端口连接" },
  sqlite: { label: "SQLite", port: 0, user: "", tone: "sqlite", hint: "打开本地数据库文件" },
  sqlserver: { label: "SQL Server", port: 1433, user: "sa", tone: "sqlserver", hint: "TDS · 主机与端口" },
  oracle: { label: "Oracle", port: 1521, user: "system", tone: "oracle", hint: "服务名 · 主机与端口" },
  mongodb: { label: "MongoDB", port: 27017, user: "", tone: "mongodb", hint: "文档数据库 · 集合浏览" },
};

export const connectionTypes: ConnectionTypeEntry[] = [
  { id: "mysql", label: "MySQL", kind: "database", databaseType: "mysql", icon: Database, tone: "mysql", available: true, hint: databaseMeta.mysql.hint },
  { id: "mariadb", label: "MariaDB", kind: "database", databaseType: "mariadb", icon: Database, tone: "mariadb", available: true, hint: databaseMeta.mariadb.hint },
  { id: "postgres", label: "PostgreSQL", kind: "database", databaseType: "postgres", icon: Database, tone: "postgres", available: true, hint: databaseMeta.postgres.hint },
  { id: "sqlserver", label: "SQL Server", kind: "database", databaseType: "sqlserver", icon: Layers3, tone: "sqlserver", available: true, hint: databaseMeta.sqlserver.hint },
  { id: "oracle", label: "Oracle", kind: "database", databaseType: "oracle", icon: Server, tone: "oracle", available: true, hint: databaseMeta.oracle.hint },
  { id: "sqlite", label: "SQLite", kind: "database", databaseType: "sqlite", icon: HardDrive, tone: "sqlite", available: true, hint: databaseMeta.sqlite.hint },
  { id: "mongodb", label: "MongoDB", kind: "database", databaseType: "mongodb", icon: Boxes, tone: "mongodb", available: true, hint: databaseMeta.mongodb.hint },
  { id: "redis", label: "Redis", kind: "database", icon: Layers3, tone: "redis", available: true, hint: "键值浏览与命令行" },
  { id: "ssh", label: "SSH", kind: "server", protocol: "ssh", icon: Radio, tone: "ssh", available: true, hint: "内置终端 · 密码 / 密钥" },
  { id: "ssh-tunnel", label: "SSH 隧道", kind: "server", protocol: "tunnel", icon: Waypoints, tone: "ssh", available: true, hint: "本地 / 远程 / 动态转发" },
  { id: "rdp", label: "RDP", kind: "server", protocol: "rdp", icon: Server, tone: "rdp", available: true, hint: "调用 Windows 远程桌面" },
  { id: "telnet", label: "Telnet", kind: "server", protocol: "telnet", icon: Cable, tone: "telnet", available: true, hint: "系统 Telnet 客户端" },
  { id: "serial", label: "串口", kind: "server", protocol: "serial", icon: Network, tone: "serial", available: true, hint: "COM 端口 · 波特率与校验" },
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
