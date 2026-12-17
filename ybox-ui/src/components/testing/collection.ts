import { isCredentialField, methods, newDraft, type Field, type HttpMethod, type RequestDraft, type SavedRequest } from "./http-client";
import { snapshotCaseDraft } from "./test-cases";

export const collectionExportFormat = "ybox-request-collection";
const maxSavedRequests = 100;

function importedFields(value: unknown): Field[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const field = entry as Record<string, unknown>;
    if (typeof field.name !== "string" || typeof field.value !== "string") return [];
    return [{
      id: typeof field.id === "string" && field.id ? field.id : crypto.randomUUID(),
      enabled: field.enabled !== false,
      name: field.name,
      value: field.value,
    }];
  });
}

function sanitizeDraft(draft: RequestDraft): RequestDraft {
  try {
    return snapshotCaseDraft(draft, {});
  } catch {
    let url = draft.url;
    try {
      const parsed = new URL(url);
      parsed.username = "";
      parsed.password = "";
      for (const key of [...parsed.searchParams.keys()]) {
        if (isCredentialField(key)) parsed.searchParams.delete(key);
      }
      url = parsed.toString();
    } catch {
      // 地址无法解析时保留原值，其余凭据字段仍会被移除。
    }
    return {
      ...draft,
      url,
      params: draft.params.filter(({ name }) => !isCredentialField(name)),
      headers: draft.headers.filter(({ name }) => !isCredentialField(name)),
      bodyType: draft.bodyType === "file" ? "none" : draft.bodyType,
      bodyFile: undefined,
      authType: "none",
      token: "",
      username: "",
      password: "",
    };
  }
}

export function exportSavedRequests(requests: SavedRequest[]): string {
  return JSON.stringify({
    format: collectionExportFormat,
    version: 1,
    exportedAt: new Date().toISOString(),
    requests: requests.map((entry) => ({
      id: entry.id,
      name: entry.name,
      at: entry.at,
      draft: sanitizeDraft(entry.draft),
    })),
  }, null, 2);
}

export function parseSavedRequests(text: string): { requests: SavedRequest[]; skipped: number } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("集合文件不是有效的 JSON。");
  }
  const list = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray((data as { requests?: unknown }).requests)
      ? (data as { requests: unknown[] }).requests
      : null;
  if (!list) throw new Error("集合文件格式无效，应为导出的请求集合 JSON。");
  const requests: SavedRequest[] = [];
  let skipped = 0;
  for (const raw of list) {
    if (requests.length >= maxSavedRequests) {
      skipped += 1;
      continue;
    }
    if (!raw || typeof raw !== "object") {
      skipped += 1;
      continue;
    }
    const item = raw as Record<string, unknown>;
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const rawDraft = item.draft;
    if (!name || !rawDraft || typeof rawDraft !== "object") {
      skipped += 1;
      continue;
    }
    const source = rawDraft as Partial<RequestDraft>;
    const method = typeof source.method === "string" && (methods as readonly string[]).includes(source.method)
      ? source.method as HttpMethod
      : null;
    if (!method || typeof source.url !== "string" || !source.url.trim()) {
      skipped += 1;
      continue;
    }
    const base = newDraft();
    const merged: RequestDraft = {
      ...base,
      method,
      url: source.url,
      name,
      params: importedFields(source.params),
      headers: importedFields(source.headers),
      bodyType: ["none", "json", "text", "xml", "raw", "form-data", "urlencoded"].includes(source.bodyType ?? "")
        ? source.bodyType as RequestDraft["bodyType"]
        : "none",
      body: typeof source.body === "string" ? source.body : "",
      bodyFields: importedFields(source.bodyFields),
      bodyFile: undefined,
      authType: "none",
      token: "",
      username: "",
      password: "",
      timeoutSeconds: typeof source.timeoutSeconds === "number" && Number.isFinite(source.timeoutSeconds)
        ? Math.min(120, Math.max(1, source.timeoutSeconds))
        : 30,
      allowPrivate: source.allowPrivate === true,
    };
    let draft: RequestDraft;
    try {
      draft = snapshotCaseDraft(merged, {});
    } catch {
      skipped += 1;
      continue;
    }
    const at = typeof item.at === "string" && !Number.isNaN(Date.parse(item.at)) ? item.at : new Date().toISOString();
    requests.push({ id: crypto.randomUUID(), name, at, draft: { ...draft, name } });
  }
  if (!requests.length) throw new Error("集合文件中没有可导入的有效请求。");
  return { requests, skipped };
}
