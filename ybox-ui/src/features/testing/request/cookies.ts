import type { HttpRequest, HttpResponse } from "./http-client";
import { readTestingSection } from "./testing-storage";

export const cookiesStorageKey = "ybox.testing.cookies.v1";
export const maxCookies = 200;

export interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expiresAt?: number;
  secure?: boolean;
  httpOnly?: boolean;
  hostOnly?: boolean;
}

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function defaultPath(url: URL): string {
  const path = url.pathname;
  if (!path || !path.startsWith("/")) return "/";
  const index = path.lastIndexOf("/");
  return index <= 0 ? "/" : path.slice(0, index);
}

function domainMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

const commonSecondLevelLabels = new Set([
  "ac", "co", "com", "edu", "go", "gov", "gr", "id", "ltd", "mil", "ne", "net", "nom", "or", "org", "plc", "res", "sch",
]);
const sharedHostingSuffixes = [
  "github.io", "gitlab.io", "herokuapp.com", "vercel.app", "netlify.app", "pages.dev", "workers.dev",
  "web.app", "firebaseapp.com", "appspot.com", "blogspot.com", "tumblr.com", "wordpress.com",
  "azurewebsites.net", "cloudfront.net", "s3.amazonaws.com", "onrender.com", "fly.dev", "deno.dev",
  "glitch.me", "repl.co", "codesandbox.io", "stackblitz.io", "surge.sh", "now.sh",
];

export function isPublicSuffix(domain: string): boolean {
  const normalized = domain.toLowerCase();
  if (sharedHostingSuffixes.includes(normalized)) return true;
  const labels = normalized.split(".");
  return labels.length === 2 && labels[1].length === 2 && commonSecondLevelLabels.has(labels[0]);
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (cookiePath === "/") return true;
  if (requestPath === cookiePath) return true;
  return requestPath.startsWith(cookiePath.endsWith("/") ? cookiePath : `${cookiePath}/`);
}

function validCookie(raw: unknown): StoredCookie | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.name !== "string" || !item.name || typeof item.value !== "string") return null;
  if (typeof item.domain !== "string" || !item.domain || typeof item.path !== "string" || !item.path.startsWith("/")) return null;
  return {
    name: item.name,
    value: item.value,
    domain: item.domain.toLowerCase(),
    path: item.path,
    expiresAt: typeof item.expiresAt === "number" && Number.isFinite(item.expiresAt) ? item.expiresAt : undefined,
    secure: item.secure === true,
    httpOnly: item.httpOnly === true,
    hostOnly: item.hostOnly !== false,
  };
}

export function readCookies(): StoredCookie[] {
  const raw = readTestingSection<unknown>("cookies", []);
  if (!Array.isArray(raw)) return [];
  return raw.map(validCookie).filter((cookie): cookie is StoredCookie => cookie !== null).slice(-maxCookies);
}

export function applySetCookies(jar: StoredCookie[], requestUrl: string, setCookieHeaders: string[], now = Date.now()): StoredCookie[] {
  const url = parseUrl(requestUrl);
  if (!url || !setCookieHeaders.length) return jar;
  const host = url.hostname.toLowerCase();
  let next = [...jar];
  for (const header of setCookieHeaders) {
    const [pair, ...attributes] = header.split(";");
    const separator = pair.indexOf("=");
    if (separator <= 0) continue;
    const name = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    if (!name || /[\s;,=]/.test(name)) continue;
    let domain = host;
    let hostOnly = true;
    let path = defaultPath(url);
    let expiresAt: number | undefined;
    let secure = false;
    let httpOnly = false;
    let expired = false;
    let invalid = false;
    for (const attribute of attributes) {
      const index = attribute.indexOf("=");
      const key = (index < 0 ? attribute : attribute.slice(0, index)).trim().toLowerCase();
      const rawValue = index < 0 ? "" : attribute.slice(index + 1).trim();
      if (key === "domain" && rawValue) {
        const requested = rawValue.replace(/^\./, "").toLowerCase();
        const singleLabel = !requested.includes(".") && requested !== host;
        const ipDomain = /^[\d.]+$/.test(requested) && requested !== host;
        if (!requested || !domainMatches(host, requested) || singleLabel || ipDomain || isPublicSuffix(requested)) {
          invalid = true;
          break;
        }
        domain = requested;
        hostOnly = false;
      } else if (key === "path" && rawValue.startsWith("/")) {
        path = rawValue;
      } else if (key === "max-age") {
        if (rawValue === "") continue;
        const seconds = Number(rawValue);
        if (Number.isFinite(seconds)) {
          if (seconds <= 0) expired = true;
          else expiresAt = now + seconds * 1000;
        }
      } else if (key === "expires" && expiresAt === undefined) {
        const parsed = Date.parse(rawValue);
        if (Number.isFinite(parsed)) {
          if (parsed <= now) expired = true;
          else expiresAt = parsed;
        }
      } else if (key === "secure") {
        secure = true;
      } else if (key === "httponly") {
        httpOnly = true;
      }
    }
    if (invalid) continue;
    next = next.filter((cookie) => !(cookie.name === name && cookie.domain === domain && cookie.path === path));
    if (!expired) next.push({ name, value, domain, path, expiresAt, secure, httpOnly, hostOnly });
  }
  return next.slice(-maxCookies);
}

export function cookieHeaderFor(jar: StoredCookie[], urlValue: string, now = Date.now()): string {
  const url = parseUrl(urlValue);
  if (!url) return "";
  const host = url.hostname.toLowerCase();
  const https = url.protocol === "https:";
  return jar
    .filter((cookie) =>
      (cookie.expiresAt === undefined || cookie.expiresAt > now) &&
      (cookie.hostOnly === false ? domainMatches(host, cookie.domain) : host === cookie.domain) &&
      pathMatches(url.pathname || "/", cookie.path) &&
      (!cookie.secure || https),
    )
    .sort((left, right) => right.path.length - left.path.length)
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

export function mergeCookies(request: HttpRequest, jar: StoredCookie[], now = Date.now()): HttpRequest {
  const header = cookieHeaderFor(jar, request.url, now);
  if (!header) return request;
  const existing = request.headers.find(({ name }) => name.toLowerCase() === "cookie");
  if (!existing) return { ...request, headers: [...request.headers, { name: "Cookie", value: header }] };
  const existingNames = new Set(existing.value.split(";").map((part) => part.trim().split("=")[0]).filter(Boolean));
  const additions = header.split("; ").filter((pair) => !existingNames.has(pair.split("=")[0]));
  if (!additions.length) return request;
  return {
    ...request,
    headers: request.headers.map((item) => item === existing ? { ...item, value: `${item.value}; ${additions.join("; ")}` } : item),
  };
}

export function collectSetCookies(jar: StoredCookie[], requestUrl: string, response: HttpResponse, now = Date.now()): StoredCookie[] {
  const headers = response.headers
    .filter(({ name }) => name.toLowerCase() === "set-cookie")
    .map(({ value }) => value);
  if (!headers.length) return jar;
  return applySetCookies(jar, requestUrl, headers, now);
}
