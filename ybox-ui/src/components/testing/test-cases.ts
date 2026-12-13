import { isCredentialField, parseUrl, type Field, type HttpResponse, type RequestDraft } from "./http-client";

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
}

export interface CaseResult {
  id: string;
  name: string;
  group: CaseGroup;
  state: "passed" | "failed" | "incomplete";
  status?: number;
  duration?: number;
}

export interface CaseReport {
  id: string;
  date: string;
  total: number;
  results: CaseResult[];
}

export const caseStorageKey = "ybox.testing.cases.v1";
export const reportStorageKey = "ybox.testing.case-reports.v1";
export const variableNamePattern = /^[A-Za-z_][\w.-]*$/;

function readArray<T>(key: string): T[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export function readCases(): SavedCase[] {
  return readArray<SavedCase>(caseStorageKey).filter((entry) => entry && typeof entry.id === "string" && entry.draft).map((entry) => ({
    ...entry,
    group: caseGroups.find(({ id }) => id === entry.group)?.id ?? "other",
  }));
}

export function readCaseReports(): CaseReport[] {
  return readArray<CaseReport>(reportStorageKey).filter((report) => report && Array.isArray(report.results));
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
    token: draft.authType === "bearer" ? substitute(draft.token, variables) : draft.token,
    username: draft.authType === "basic" ? substitute(draft.username, variables) : draft.username,
    password: draft.authType === "basic" ? substitute(draft.password, variables) : draft.password,
  };
}

export function snapshotCaseDraft(draft: RequestDraft, variables: Environment): RequestDraft {
  if (draft.bodyType === "file") throw new Error("文件请求请从 API 请求页发送。");
  const url = parseUrl(substitute(draft.url, variables));
  const template = draft.url.trim().split("#")[0];
  const [base, ...query] = template.split("?");
  const isCredentialName = (name: string) => {
    const resolved = substitute(name, variables);
    return isCredentialField(new URLSearchParams(`${resolved}=`).keys().next().value ?? resolved);
  };
  const keepField = ({ name, enabled }: Field) => !isCredentialField(name) && (!enabled || !isCredentialName(name));
  const usesFields = draft.bodyType === "form-data" || draft.bodyType === "urlencoded";
  if (url.searchParams.size && !query.length && template.includes("{{")) {
    const containsCredentials = [...url.searchParams.keys()].some(isCredentialField);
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
  };
}

export function evaluateCase(entry: SavedCase, outcome: Outcome): CaseResult {
  const response = outcome.response;
  let state: CaseResult["state"] = "failed";
  if (response?.status === entry.expectedStatus) {
    if (!entry.expectedText || response.body.includes(entry.expectedText)) state = "passed";
    else if (response.truncated) state = "incomplete";
  }
  return { id: entry.id, name: entry.name, group: entry.group, state, status: response?.status, duration: response?.duration_ms };
}
