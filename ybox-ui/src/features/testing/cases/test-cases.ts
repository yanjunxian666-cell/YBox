import {
  cloneAssertions, evaluateAssertions, legacyAssertions, validateAssertions,
  type Assertion, type AssertionOutcome, type ValueOperator,
} from "@/features/testing/assertions/assertions";
import type { DataRow } from "@/features/testing/request/data-driven";
import { cloneExtractions, validateExtractions, type Extraction, type ExtractionOutcome } from "@/features/testing/assertions/extractions";
import { mask, sensitive } from "@/features/testing/capture/capture-mask";
import { methods, newDraft, parseUrl, type Field, type HttpMethod, type HttpResponse, type RequestDraft } from "@/features/testing/request/http-client";
import { readTestingSection } from "@/features/testing/request/testing-storage";

export const caseGroups = [
  { id: "positive", label: "正向" },
  { id: "negative", label: "负向" },
  { id: "boundary", label: "边界值" },
  { id: "security", label: "安全性" },
  { id: "other", label: "其他" },
] as const;

export type CaseGroup = (typeof caseGroups)[number]["id"];
export type Environment = Record<string, string>;
export type Outcome = { response: HttpResponse; error?: never } | { response?: never; error: string };

export interface SavedCase {
  id: string;
  name: string;
  group: CaseGroup;
  draft: RequestDraft;
  expectedStatus: number;
  expectedText: string;
  expectedDurationMs?: number;
  assertions?: Assertion[];
  extractions?: Extraction[];
}

export interface CaseResult {
  id: string;
  name: string;
  group: CaseGroup;
  state: "passed" | "failed" | "incomplete";
  status?: number;
  duration?: number;
  message?: string;
  attempts?: number;
  assertions?: AssertionOutcome[];
  extractions?: ExtractionOutcome[];
  caseId?: string;
  dataRow?: number;
  data?: DataRow;
}

export interface RunOptions {
  retries: number;
  stopOnFailure: boolean;
}

export interface CaseReport {
  id: string;
  date: string;
  total: number;
  results: CaseResult[];
  options?: RunOptions;
  dataRows?: number;
}

export const caseStorageKey = "ybox.testing.cases.v1";
export const reportStorageKey = "ybox.testing.case-reports.v1";
export const variableNamePattern = /^[A-Za-z_][\w.-]*$/;

export function readCases(): SavedCase[] {
  const stored = readTestingSection<SavedCase[]>("cases", []);
  return (Array.isArray(stored) ? stored : []).filter((entry) => entry && typeof entry.id === "string" && entry.draft).map((entry) => ({
    ...entry,
    group: caseGroups.find(({ id }) => id === entry.group)?.id ?? "other",
  }));
}

export function readCaseReports(): CaseReport[] {
  const stored = readTestingSection<CaseReport[]>("reports", []);
  return (Array.isArray(stored) ? stored : [])
    .filter((report) => report && Array.isArray(report.results))
    .map(sanitizeReport);
}

function substitute(value: string, variables: Environment): string {
  return value.replace(/\{\{\s*([A-Za-z_][\w.-]*)\s*\}\}/g, (_match, name: string) => {
    if (!Object.hasOwn(variables, name)) throw new Error(`缺少环境变量 ${name}。`);
    return variables[name];
  });
}

function substituteFields(fields: Field[], variables: Environment): Field[] {
  return fields.map((field) => field.enabled ? {
    ...field,
    name: substitute(field.name, variables),
    value: substitute(field.value, variables),
  } : field);
}

export function resolveDraft(draft: RequestDraft, variables: Environment): RequestDraft {
  const hasBody = draft.method !== "GET" && draft.method !== "HEAD" && draft.bodyType !== "none";
  const usesFields = draft.bodyType === "form-data" || draft.bodyType === "urlencoded";
  return {
    ...draft,
    url: substitute(draft.url, variables),
    params: substituteFields(draft.params, variables),
    headers: substituteFields(draft.headers, variables),
    body: hasBody && !usesFields && draft.bodyType !== "file" ? substitute(draft.body, variables) : draft.body,
    bodyFields: hasBody && usesFields ? substituteFields(draft.bodyFields ?? [], variables) : draft.bodyFields,
    token: draft.authType !== "none" && draft.authType !== "basic" ? substitute(draft.token, variables) : draft.token,
    username: draft.authType === "basic" ? substitute(draft.username, variables) : draft.username,
    password: draft.authType === "basic" ? substitute(draft.password, variables) : draft.password,
    authHeaderName: draft.authType === "custom" && draft.authHeaderName ? substitute(draft.authHeaderName, variables) : draft.authHeaderName,
  };
}

export function snapshotCaseDraft(draft: RequestDraft, variables: Environment): RequestDraft {
  if (draft.bodyType === "file") throw new Error("文件请求请从 API 请求页发送。");
  const url = parseUrl(substitute(draft.url, variables));
  const template = draft.url.trim().split("#")[0];
  const [base, ...query] = template.split("?");
  const isCredentialName = (name: string) => {
    const resolved = substitute(name, variables);
    return sensitive(new URLSearchParams(`${resolved}=`).keys().next().value ?? resolved);
  };
  const keepField = ({ name }: Field) => !sensitive(name) && !isCredentialName(name);
  const usesFields = draft.bodyType === "form-data" || draft.bodyType === "urlencoded";
  if (url.searchParams.size && !query.length && template.includes("{{")) {
    const containsCredentials = [...url.searchParams.keys()].some(sensitive);
    if (containsCredentials) throw new Error("用例地址中的授权参数请移到授权页。");
  }
  const safeQuery = query.join("?").split("&").filter((entry) => entry && !isCredentialName(entry.split("=")[0])).join("&");
  return {
    ...draft,
    url: safeQuery ? `${base}?${safeQuery}` : base,
    params: draft.params.filter(keepField),
    headers: draft.headers.filter(keepField),
    body: usesFields || draft.bodyType === "none" ? "" : draft.body,
    bodyFields: usesFields ? draft.bodyFields?.filter(keepField) : undefined,
    bodyFile: undefined,
    authType: "none",
    token: "",
    username: "",
    password: "",
    authHeaderName: "",
  };
}

export function caseAssertions(entry: SavedCase): Assertion[] {
  return entry.assertions?.length ? entry.assertions : legacyAssertions(entry.expectedStatus, entry.expectedText, entry.expectedDurationMs);
}

export function evaluateCase(entry: SavedCase, outcome: Outcome): CaseResult {
  const response = outcome.response;
  let state: CaseResult["state"] = "failed";
  let message: string | undefined;
  let assertions: AssertionOutcome[] | undefined;
  if (response) {
    assertions = evaluateAssertions(caseAssertions(entry), response);
    const failed = assertions.filter(({ passed }) => !passed);
    if (!failed.length) state = "passed";
    else if (failed.every(({ partial }) => partial === true)) state = "incomplete";
    if (failed.length) {
      const first = failed[0];
      const actual = first.actual && first.sensitive ? mask : first.actual;
      message = `${first.description}${actual ? ` · 实际：${actual}` : ""}`;
    }
  } else {
    message = outcome.error;
  }
  return { id: entry.id, name: entry.name, group: entry.group, state, status: response?.status, duration: response?.duration_ms, message, assertions };
}

export const caseExportFormat = "ybox-test-cases";
const importedBodyTypes = ["none", "json", "merge-patch", "json-patch", "text", "xml", "raw", "form-data", "urlencoded"] as const;

export function sanitizeTemplateDraft(draft: RequestDraft): RequestDraft {
  const rawUrl = draft.url.trim().split("#")[0];
  const [rawBase, ...query] = rawUrl.split("?");
  const base = rawBase.replace(/^(https?:\/\/)[^/]*@/i, "$1");
  const validationUrl = base
    .replace(/^\{\{[^{}]*\}\}/, "https://placeholder")
    .replace(/:(\{\{[^{}]*\}\})(?=[/?#]|$)/, ":443")
    .replace(/\{\{[^{}]*\}\}/g, "placeholder");
  parseUrl(validationUrl);
  const keepName = (name: string) => !name.includes("{{") && !sensitive(name);
  const safeQuery = query.join("?").split("&").filter((entry) => {
    if (!entry) return false;
    const key = entry.split("=")[0];
    let decoded = key;
    try {
      decoded = decodeURIComponent(key.replace(/\+/g, " "));
    } catch {
      // 保留原始键名用于判断。
    }
    return !key.includes("{{") && !sensitive(decoded);
  }).join("&");
  const usesFields = draft.bodyType === "form-data" || draft.bodyType === "urlencoded";
  return {
    ...draft,
    url: safeQuery ? `${base}?${safeQuery}` : base,
    params: draft.params.filter(({ name }) => keepName(name)),
    headers: draft.headers.filter(({ name }) => keepName(name)),
    body: usesFields || draft.bodyType === "none" || draft.bodyType === "file" ? "" : draft.body,
    bodyFields: usesFields ? draft.bodyFields?.filter(({ name }) => keepName(name)) : undefined,
    bodyType: draft.bodyType === "file" ? "none" : draft.bodyType,
    bodyFile: undefined,
    authType: "none",
    token: "",
    username: "",
    password: "",
    authHeaderName: "",
  };
}

export function exportCases(cases: SavedCase[]): string {
  return JSON.stringify({
    format: caseExportFormat,
    version: 1,
    exportedAt: new Date().toISOString(),
    cases: cases.map((entry) => ({
      id: entry.id,
      name: entry.name,
      group: entry.group,
      draft: sanitizeTemplateDraft(entry.draft),
      assertions: cloneAssertions(caseAssertions(entry)),
      extractions: entry.extractions?.length ? cloneExtractions(entry.extractions) : undefined,
      expectedStatus: entry.expectedStatus,
      expectedText: entry.expectedText,
      expectedDurationMs: entry.expectedDurationMs,
    })),
  }, null, 2);
}

function importedOperator(value: unknown): ValueOperator | null {
  return value === "exists" || value === "equals" || value === "contains" ? value : null;
}

function normalizeImportedAssertion(raw: unknown): Assertion | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === "string" && item.id ? item.id : crypto.randomUUID();
  const enabled = item.enabled !== false;
  const text = (key: string) => typeof item[key] === "string" ? item[key] as string : "";
  switch (item.type) {
    case "status":
      return { id, enabled, type: "status", min: text("min") || "200", max: text("max") || "299" };
    case "header": {
      const operator = importedOperator(item.operator);
      return operator ? { id, enabled, type: "header", name: text("name"), operator, value: text("value") } : null;
    }
    case "json": {
      const operator = importedOperator(item.operator);
      return operator ? { id, enabled, type: "json", path: text("path"), operator, value: text("value") } : null;
    }
    case "regex":
      return { id, enabled, type: "regex", target: item.target === "headers" ? "headers" : "body", pattern: text("pattern") };
    case "text":
      return { id, enabled, type: "text", value: text("value") };
    case "duration":
      return { id, enabled, type: "duration", maxMs: text("maxMs") || "1000" };
    case "size":
      return { id, enabled, type: "size", maxBytes: text("maxBytes") || "1048576" };
    default:
      return null;
  }
}

function normalizeImportedExtraction(raw: unknown): Extraction | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const id = typeof item.id === "string" && item.id ? item.id : crypto.randomUUID();
  const enabled = item.enabled !== false;
  const variable = typeof item.variable === "string" ? item.variable : "";
  if (item.type === "json") return { id, enabled, type: "json", path: typeof item.path === "string" ? item.path : "", variable };
  if (item.type === "regex") return { id, enabled, type: "regex", pattern: typeof item.pattern === "string" ? item.pattern : "", variable };
  if (item.type === "header") return { id, enabled, type: "header", name: typeof item.name === "string" ? item.name : "", variable };
  return null;
}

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

export function parseCases(text: string): { cases: SavedCase[]; skipped: number } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("用例文件不是有效的 JSON。");
  }
  const list = Array.isArray(data)
    ? data
    : data && typeof data === "object" && Array.isArray((data as { cases?: unknown }).cases)
      ? (data as { cases: unknown[] }).cases
      : null;
  if (!list) throw new Error("用例文件格式无效，应为导出的用例集 JSON。");
  const cases: SavedCase[] = [];
  let skipped = 0;
  for (const raw of list) {
    if (cases.length >= 500) {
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
      bodyType: importedBodyTypes.includes(source.bodyType as (typeof importedBodyTypes)[number])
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
      allowPrivate: source.allowPrivate !== false,
    };
    let draft: RequestDraft;
    try {
      draft = sanitizeTemplateDraft(merged);
    } catch {
      skipped += 1;
      continue;
    }
    const rawAssertions = Array.isArray(item.assertions) ? item.assertions : [];
    const parsedAssertions = rawAssertions
      .map(normalizeImportedAssertion)
      .filter((value): value is Assertion => value !== null);
    const assertions = parsedAssertions.length && validateAssertions(parsedAssertions) === undefined
      ? parsedAssertions
      : legacyAssertions(
          typeof item.expectedStatus === "number" && Number.isInteger(item.expectedStatus) ? item.expectedStatus : 200,
          typeof item.expectedText === "string" ? item.expectedText : "",
          typeof item.expectedDurationMs === "number" && item.expectedDurationMs > 0 ? item.expectedDurationMs : undefined,
        );
    const rawExtractions = Array.isArray(item.extractions) ? item.extractions : [];
    const parsedExtractions = rawExtractions
      .map(normalizeImportedExtraction)
      .filter((value): value is Extraction => value !== null);
    const extractions = parsedExtractions.length && validateExtractions(parsedExtractions) === undefined
      ? parsedExtractions
      : undefined;
    const statusAssertion = assertions.find((assertion) => assertion.type === "status");
    const textAssertion = assertions.find((assertion) => assertion.type === "text");
    const durationAssertion = assertions.find((assertion) => assertion.type === "duration");
    cases.push({
      id: crypto.randomUUID(),
      name,
      group: caseGroups.find(({ id }) => id === item.group)?.id ?? "other",
      draft,
      assertions,
      extractions,
      expectedStatus: statusAssertion?.type === "status" && Number.isInteger(Number(statusAssertion.min)) ? Number(statusAssertion.min) : 200,
      expectedText: textAssertion?.type === "text" ? textAssertion.value : "",
      expectedDurationMs: durationAssertion?.type === "duration" && Number.isFinite(Number(durationAssertion.maxMs))
        ? Math.round(Number(durationAssertion.maxMs))
        : undefined,
    });
  }
  if (!cases.length) throw new Error("用例文件中没有可导入的有效用例。");
  return { cases, skipped };
}

function escapeHtml(value: string): string {
  const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" };
  return value.replace(/[&<>"']/g, (character) => entities[character]);
}

export function maskDataRow(row: DataRow): DataRow {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, sensitive(key) ? mask : value]));
}

function outcomeSensitive(outcome: AssertionOutcome): boolean {
  return outcome.sensitive === true || sensitive(outcome.description);
}

export function sanitizeReport(report: CaseReport): CaseReport {
  return {
    ...report,
    results: report.results.map((result) => {
      const extractions = result.extractions?.map((item) =>
        item.value !== undefined && item.value !== mask && (item.sensitive === true || sensitive(item.variable))
          ? { ...item, value: mask }
          : item,
      );
      const assertions = result.assertions?.map((item) =>
        item.actual && item.actual !== mask && outcomeSensitive(item)
          ? { ...item, actual: mask, sensitive: true }
          : item,
      );
      let message = result.message;
      if (message) {
        for (const item of result.assertions ?? []) {
          if (item.actual && item.actual !== mask && outcomeSensitive(item)) {
            const suffix = ` · 实际：${item.actual}`;
            message = message.includes(suffix)
              ? message.replace(suffix, ` · 实际：${mask}`)
              : message.replaceAll(item.actual, mask);
          }
        }
      }
      return {
        ...result,
        ...(result.data ? { data: maskDataRow(result.data) } : {}),
        ...(extractions ? { extractions } : {}),
        ...(assertions ? { assertions } : {}),
        ...(message !== undefined ? { message } : {}),
      };
    }),
  };
}

export function reportHtml(report: CaseReport): string {
  report = sanitizeReport(report);
  const passed = report.results.filter((entry) => entry.state === "passed").length;
  const failed = report.results.filter((entry) => entry.state === "failed").length;
  const incomplete = report.results.filter((entry) => entry.state === "incomplete").length;
  const stateLabels = { passed: "通过", failed: "失败", incomplete: "内容截断" } as const;
  const rows = report.results.map((result) => {
    const assertions = (result.assertions ?? []).map((item) => {
      const label = item.partial ? "截断" : item.passed ? "通过" : "失败";
      return `<li>[${label}] ${escapeHtml(item.description)}${item.actual ? ` · 实际：${escapeHtml(outcomeSensitive(item) ? mask : item.actual)}` : ""}</li>`;
    }).join("");
    const extractions = (result.extractions ?? []).map((item) => `<li>[提取] ${escapeHtml(item.variable)} ${item.error ? `失败：${escapeHtml(item.error)}` : `= ${escapeHtml(item.sensitive === true || sensitive(item.variable) ? mask : item.value ?? "")}`}</li>`).join("");
    const details = assertions || extractions ? `<ul>${assertions}${extractions}</ul>` : "";
    const message = result.message ? `<p>${escapeHtml(result.message)}</p>` : "";
    const dataSummary = result.dataRow !== undefined
      ? `<p>数据行 ${result.dataRow}${result.data ? `：${Object.entries(result.data).map(([key, value]) => `${escapeHtml(key)}=${escapeHtml(sensitive(key) ? mask : value)}`).join(", ")}` : ""}</p>`
      : "";
    return `<tr>
<td>${escapeHtml(result.name)}</td>
<td>${escapeHtml(caseGroups.find(({ id }) => id === result.group)?.label ?? "其他")}</td>
<td>${stateLabels[result.state]}</td>
<td>${result.status ?? "—"}</td>
<td>${result.duration != null ? `${result.duration} ms` : "—"}</td>
<td>${result.attempts ?? 1} 次</td>
<td>${dataSummary}${message}${details}</td>
</tr>`;
  }).join("\n");
  const options = report.options
    ? `重试 ${report.options.retries} 次 · ${report.options.stopOnFailure ? "失败后停止" : "失败后继续"}`
    : "";
  const meta = [
    `时间：${new Date(report.date).toLocaleString("zh-CN", { hour12: false })}`,
    `完成 ${report.results.length}/${report.total}`,
    `通过 ${passed}`,
    `失败 ${failed}`,
    `内容截断 ${incomplete}`,
    report.dataRows ? `数据行 ${report.dataRows}` : "",
    options,
  ].filter(Boolean).map(escapeHtml).join(" · ");
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>YBox 测试报告</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:24px;color:#111827;font-size:13px}h1{font-size:18px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #d1d5db;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f3f4f6}ul{margin:4px 0 0;padding-left:16px}p{margin:0 0 4px}.meta{color:#4b5563;margin:8px 0 16px}</style>
</head>
<body>
<h1>YBox 测试报告</h1>
<p class="meta">${meta}</p>
<table>
<thead><tr><th>用例</th><th>分组</th><th>结果</th><th>状态码</th><th>耗时</th><th>尝试</th><th>断言、提取与信息</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
</body>
</html>`;
}
