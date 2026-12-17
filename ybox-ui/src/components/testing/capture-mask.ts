import { isCredentialField, type Header } from "./http-client";

export const mask = "••••••••";
const sensitiveNames = /^(?:(?:x-amz-|x-goog-)?(?:signature|credential)|x-auth|code|sig|key|session|auth)$/i;
const urlHeaders = new Set(["location", "content-location", "referer", "referrer"]);

export function sensitive(name: string): boolean {
  return isCredentialField(name) || sensitiveNames.test(name);
}

export function maskUrl(value: string, base?: string): string {
  try {
    const url = new URL(value, base);
    const parameters = [...url.searchParams];
    const containsCredential = parameters.some(([name]) => sensitive(name));
    if (!url.username && !url.password && !containsCredential) return value;
    if (url.username) url.username = mask;
    if (url.password) url.password = mask;
    if (containsCredential) {
      url.search = new URLSearchParams(parameters.map(([name, original]) => [name, sensitive(name) ? mask : original])).toString();
    }
    return url.href;
  } catch {
    return value;
  }
}

export function maskHeaders(headers: Header[], base: string): Header[] {
  return headers.map(({ name, value }) => ({
    name,
    value: sensitive(name) ? mask : urlHeaders.has(name.toLowerCase()) ? maskUrl(value, base) : value,
  }));
}
