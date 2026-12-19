import { routes } from "./speed-analysis";
import type { SpeedTestNode } from "./speed-test-api";

export interface SpeedTestReport {
  id: string;
  transport?: "proxy" | "system" | "mixed";
  rounds?: number;
  family?: string;
  streams?: number;
  downloadLoaded?: number;
  uploadLoaded?: number;
  interfaceIndex?: number;
  downloadPeak?: number;
  uploadPeak?: number;
  finishedAt: number;
  p95Ms?: number;
  retried?: boolean;
  measuredAt?: Partial<Record<"latency"|"download"|"upload", number>>;
  downloadBytes?:number;
  uploadBytes?:number;
  node: SpeedTestNode;
  lite: boolean;
  downloadMbps: number;
  uploadMbps: number;
  latencyMs: number;
  jitterMs: number;
}

const storageKey = "ybox.speed-test-reports";
const maxReports = 20;

function isReport(value: unknown): value is SpeedTestReport {
  if (!value || typeof value !== "object") return false;
  const item = value as Partial<SpeedTestReport>;
  return (
    typeof item.id === "string"
    && item.id.length > 0
    && [item.rounds,item.streams,item.downloadLoaded,item.uploadLoaded,item.interfaceIndex, item.downloadPeak, item.uploadPeak, item.downloadBytes, item.uploadBytes].every(v => v == null || (Number.isFinite(v) && v >= 0))
    && typeof item.finishedAt === "number"
    && Number.isFinite(item.finishedAt)
    && typeof item.node === "string" && Object.hasOwn(routes,item.node)
    && (item.transport == null || ["proxy","system","mixed"].includes(item.transport))
    && (item.family == null || ["auto","v4","v6"].includes(item.family))
    && typeof item.lite === "boolean"
    && typeof item.downloadMbps === "number"
    && typeof item.uploadMbps === "number"
    && typeof item.latencyMs === "number"
    && (item.p95Ms == null || typeof item.p95Ms === "number")
    && typeof item.jitterMs === "number"
  );
}

export function loadSpeedReports(): SpeedTestReport[] {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isReport).slice(0, maxReports);
  } catch {
    return [];
  }
}

export function saveSpeedReports(reports: SpeedTestReport[]) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(reports.slice(0, maxReports)));
  } catch {
    // 忽略本地存储不可用的情况
  }
}

export function addSpeedReport(reports: SpeedTestReport[], report: SpeedTestReport): SpeedTestReport[] {
  return [report, ...reports.filter((item) => item.id !== report.id)].slice(0, maxReports);
}

export function speedReportsToJson(reports: SpeedTestReport[]): string {
  return JSON.stringify({ exportedAt: new Date().toISOString(), reports }, null, 2);
}

export function speedReportsToCsv(reports: SpeedTestReport[]): string {
  const header = "finishedAt,node,mode,downloadMbps,uploadMbps,latencyMs,jitterMs,p95Ms,downloadPeakMbps,uploadPeakMbps,downloadBytes,uploadBytes,interfaceIndex,retried,rounds,family,streams,downloadLoadedMs,uploadLoadedMs,transport";
  const rows = reports.map((report) =>
    [
      new Date(report.finishedAt).toISOString(),
      report.node,
      report.lite ? "lite" : "standard",
      report.downloadMbps.toFixed(2),
      report.uploadMbps.toFixed(2),
      report.latencyMs.toFixed(2),
      report.jitterMs.toFixed(2),
      report.p95Ms?.toFixed(2),
      report.downloadPeak?.toFixed(2),
      report.uploadPeak?.toFixed(2),
      report.downloadBytes, report.uploadBytes, report.interfaceIndex, Boolean(report.retried),
      report.rounds ?? 1, report.family ?? "auto", report.streams || "auto", report.downloadLoaded, report.uploadLoaded, report.transport,
    ].join(","),
  );
  return [header, ...rows].join("\n");
}

export function downloadTextFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}
