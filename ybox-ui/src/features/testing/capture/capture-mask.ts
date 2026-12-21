import { isCredentialField, type Header } from "@/features/testing/request/http-client";

export const mask = "••••••••";
const sensitiveNames = /^(?:(?:x-amz-|x-goog-)?(?:signature|credential)|x-auth|code|sig|key|session|auth)$/i;
const urlHeaders = new Set(["location", "content-location", "referer", "referrer"]);

export function sensitive(name: string): boolean {
  return isCredentialField(name) || sensitiveNames.test(name);
}

function maskUrlText(value: string): string {
  return value
    .replace(/^([a-z][a-z0-9+.-]*:\/\/)([^/@?#\s]+)@/i, (_whole, scheme: string) => `${scheme}${mask}@`)
    .replace(/([?&])([^=&#?\s]+)=([^&#\s]*)/g, (whole, separator: string, rawKey: string) => {
      let key = rawKey;
      try {
        key = decodeURIComponent(rawKey.replace(/\+/g, " "));
      } catch {
        // 保留原始键名用于判断。
      }
      return sensitive(key) ? `${separator}${rawKey}=${mask}` : whole;
    });
}

export function maskUrl(value: string, base?: string): string {
  try {
    const url = new URL(value, base);
    const containsCredential = [...url.searchParams].some(([name]) => sensitive(name));
    if (!url.username && !url.password && !containsCredential) return value;
    // 对原始 URL 文本脱敏，避免 URL 序列化把占位符编码为 %E2%80%A2。
    return maskUrlText(base ? url.href : value);
  } catch {
    return maskUrlText(value);
  }
}

export function maskHeaders(headers: Header[], base: string): Header[] {
  return headers.map(({ name, value }) => ({
    name,
    value: sensitive(name) ? mask : urlHeaders.has(name.toLowerCase()) ? maskUrl(value, base) : value,
  }));
}

function maskJsonValue(value: unknown): { value: unknown; changed: boolean } {
  if (Array.isArray(value)) {
    let changed = false;
    const next = value.map((item) => {
      const result = maskJsonValue(item);
      changed ||= result.changed;
      return result.value;
    });
    return { value: changed ? next : value, changed };
  }
  if (value && typeof value === "object") {
    let changed = false;
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (sensitive(key)) {
        next[key] = mask;
        changed = true;
      } else {
        const result = maskJsonValue(item);
        next[key] = result.value;
        changed ||= result.changed;
      }
    }
    return { value: changed ? next : value, changed };
  }
  return { value, changed: false };
}

function maskMultipartBody(body: string, contentType: string): string | null {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType);
  const boundary = boundaryMatch?.[1] ?? boundaryMatch?.[2];
  if (!boundary) return null;
  const delimiter = `--${boundary}`;
  if (!body.includes(delimiter)) return null;
  let changed = false;
  const parts = body.split(delimiter).map((part) => {
    const separator = part.includes("\r\n\r\n") ? "\r\n\r\n" : part.includes("\n\n") ? "\n\n" : null;
    if (!separator) return part;
    const index = part.indexOf(separator);
    const headers = part.slice(0, index);
    const disposition = /content-disposition:[^\r\n]*/i.exec(headers)?.[0] ?? "";
    const name = /\bname="([^"]*)"/i.exec(disposition)?.[1];
    if (!name || !sensitive(name)) return part;
    changed = true;
    const content = part.slice(index + separator.length);
    const lineEnding = content.endsWith("\r\n") ? "\r\n" : content.endsWith("\n") ? "\n" : "";
    return `${part.slice(0, index + separator.length)}${mask}${lineEnding}`;
  });
  return changed ? parts.join(delimiter) : body;
}

function maskXmlBody(body: string): string {
  return body.replace(
    /<([A-Za-z_][\w:.-]*)(\s[^<>]*)?>([^<]*)<\/\1>/g,
    (whole, tag: string, attributes: string | undefined, value: string) => {
      const local = tag.split(":").pop() ?? tag;
      return sensitive(local) && value ? `<${tag}${attributes ?? ""}>${mask}</${tag}>` : whole;
    },
  );
}

export function maskBody(body: string | undefined, contentType?: string): string | undefined {
  if (body === undefined) return undefined;
  const rawType = (contentType ?? "").trim();
  const type = rawType.split(";")[0].trim().toLowerCase();
  if (type.endsWith("/json") || type.endsWith("+json") || (!type && /^\s*[\[{]/.test(body))) {
    try {
      const parsed: unknown = JSON.parse(body);
      const masked = maskJsonValue(parsed);
      return masked.changed ? JSON.stringify(masked.value) : body;
    } catch {
      // 非合法 JSON 时继续按文本规则脱敏。
    }
  }
  if (type === "application/x-www-form-urlencoded") {
    try {
      const params = new URLSearchParams(body);
      let changed = false;
      const next = new URLSearchParams();
      for (const [key, value] of params) {
        const maskIt = sensitive(key);
        if (maskIt) changed = true;
        next.append(key, maskIt ? mask : value);
      }
      return changed ? next.toString() : body;
    } catch {
      // 解析失败时按普通文本处理。
    }
  }
  if (type === "multipart/form-data") {
    const masked = maskMultipartBody(body, rawType);
    if (masked !== null) return masked;
  }
  const xml = type.endsWith("/xml") || type.endsWith("+xml") || /^\s*</.test(body);
  const prepared = xml ? maskXmlBody(body) : body;
  return prepared.replace(
    /((?:^|[?&\s,{])["']?([A-Za-z0-9_.-]+)["']?\s*[:=]\s*)(["']?)([^"'&\s,}]+)/gi,
    (whole, prefix: string, key: string, quote: string) => sensitive(key) ? `${prefix}${quote}${mask}` : whole,
  );
}
