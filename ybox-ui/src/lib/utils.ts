import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// 常见 Windows/系统网络错误码的可读提示；命中时保留原始错误，方便排查。
const OS_ERROR_HINTS: Array<[RegExp, string]> = [
  [/\b(?:os error 10061|WSAECONNREFUSED)\b/i, "连接被拒绝：目标端口未监听或服务未启动"],
  [/\b(?:os error 10060|WSAETIMEDOUT)\b/i, "连接超时：目标主机未响应"],
  [/\b(?:os error 10054|WSAECONNRESET)\b/i, "连接被重置：对端中断了连接"],
  [/\b(?:os error 11001|WSAHOST_NOT_FOUND)\b/i, "无法解析主机名：请检查域名或网络"],
  [/\b(?:os error 10013|WSAEACCES)\b/i, "没有权限访问目标端口或文件"],
  [/\b(?:os error 32|os error 33)\b/i, "文件正被其他程序占用"],
  [/No such host is known|failed to lookup address information/i, "无法解析主机名：请检查域名或网络"],
  [/actively refused|Connection refused/i, "连接被拒绝：目标端口未监听或服务未启动"],
];

export function errorMessage(error: unknown) {
  const raw = error instanceof Error ? error.message : String(error);
  for (const [pattern, hint] of OS_ERROR_HINTS) {
    if (pattern.test(raw) && !raw.includes(hint)) {
      return raw.replace(pattern, (matched) => `${hint}（${matched}）`);
    }
  }
  return raw;
}

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes === null) return "—";
  if (bytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

export function formatNumber(value?: number): string {
  return value === undefined || value === null ? "—" : value.toLocaleString();
}

export function formatDuration(ms?: number): string {
  if (ms === undefined) return "—";
  if (ms < 1) return "<1 ms";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

export function displayCell(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "object") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

export function quoteIdent(value: string, databaseType?: string): string {
  if (databaseType === "sqlserver") return `[${value.replaceAll("]", "]]")}]`;
  const quote = databaseType === "mysql" || databaseType === "mariadb" ? "`" : '"';
  return `${quote}${value.replaceAll(quote, quote + quote)}${quote}`;
}

export function sqlToCsv(columns: string[], rows: Record<string, unknown>[]): string {
  const escape = (value: unknown) => {
    const text = value === null || value === undefined ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return [columns.map(escape).join(","), ...rows.map((row) => columns.map((column) => escape(row[column])).join(","))].join("\r\n");
}

export function downloadFile(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

