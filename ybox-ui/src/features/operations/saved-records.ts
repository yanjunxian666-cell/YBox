import { readAppSection, writeAppSection } from "@/services/app-storage";
import { notifyMonitorsChanged, notifyServersChanged, normalizeProfile, type Profile } from "./profiles";
import type { SshEndpoint } from "./operations-api";

export function readServers(): Profile[] {
  const data = readAppSection<unknown>("servers", []);
  if (!Array.isArray(data)) return [];
  return data.map((entry) => normalizeProfile(entry as SshEndpoint));
}

export async function writeServers(entries: Profile[]): Promise<boolean> {
  const stored = await writeAppSection("servers", entries);
  if (stored) notifyServersChanged();
  return stored;
}

export interface MonitorTarget {
  id: string;
  url: string;
  allowPrivate?: boolean;
}

function isMonitor(value: unknown): value is MonitorTarget {
  if (!value || typeof value !== "object") return false;
  const target = value as Partial<MonitorTarget>;
  return typeof target.id === "string" && typeof target.url === "string";
}

export function readMonitors(): MonitorTarget[] {
  const data = readAppSection<unknown>("monitors", []);
  if (!Array.isArray(data)) return [];
  return data.filter(isMonitor);
}

export async function writeMonitors(entries: MonitorTarget[]): Promise<boolean> {
  const stored = await writeAppSection("monitors", entries);
  if (stored) notifyMonitorsChanged();
  return stored;
}
