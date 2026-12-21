import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  Activity, ArrowLeft, Bookmark, ChevronDown, ChevronLeft, ChevronRight, Clipboard, Code, Cookie, Copy, Download, Eraser, FileCode, FileText,
  FlaskConical, FolderOpen, Gauge, History, ListChecks, LoaderCircle, Pencil, Plus, RotateCcw, Save, Search, Send, Trash2, Variable, X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent, type FormEvent } from "react";
import { toast } from "sonner";
import { cn, downloadFile } from "../lib/utils";
import { Button } from "../components/ui/Button";
import { Input, Select, Textarea } from "../components/ui/Input";
import { Modal } from "../components/ui/Modal";
import {
  buildRequest, exportCurl, generateCode, importCurl, isCurl, methods, newDraft, parseRawRequest, readRequestHistory, readSavedRequests, sendRequest,
  stripClientManagedHeaders,
  type CodeLanguage, type HttpMethod, type RequestDraft, type RequestHistoryEntry, type SavedRequest,
} from "@/features/testing/request/http-client";
import {
  EmptyPanel, MethodLabel, PanelTabs, RequestDetails, RequestStrip, ResponsePanel, ResponseStatus, methodColor,
} from "@/features/testing/request/RequestEditor";
import { CaptureWorkspace, createCaptureEntry, type CaptureEntry } from "@/features/testing/capture/CaptureWorkspace";
import { BenchmarkWorkspace } from "@/features/testing/benchmark/BenchmarkWorkspace";
import { CasesWorkspace } from "@/features/testing/cases/CasesWorkspace";
import { AssertionEditor } from "@/features/testing/assertions/AssertionEditor";
import { ExtractionEditor } from "@/features/testing/assertions/ExtractionEditor";
import { RequestSplit } from "@/features/testing/request/RequestSplit";
import {
  cloneAssertions, evaluateAssertions, newAssertion, validateAssertions,
  type Assertion,
} from "@/features/testing/assertions/assertions";
import { applyExtractions, cloneExtractions, validateExtractions, type Extraction } from "@/features/testing/assertions/extractions";
import { activeEnvironment, activeVariables, readEnvironments, type EnvironmentState } from "@/features/testing/request/environments";
import { collectSetCookies, mergeCookies, readCookies, type StoredCookie } from "@/features/testing/request/cookies";
import { mask, maskUrl } from "@/features/testing/capture/capture-mask";
import { writeTestingSection } from "@/features/testing/request/testing-storage";
import { exportSavedRequests, parseSavedRequests } from "@/features/testing/request/collection";
import type { DataRow } from "@/features/testing/request/data-driven";
import {
  caseAssertions, caseGroups, evaluateCase, maskDataRow, readCaseReports, readCases, resolveDraft, sanitizeReport, snapshotCaseDraft, variableNamePattern,
  type CaseGroup, type CaseReport, type CaseResult, type Environment, type Outcome, type RunOptions, type SavedCase,
} from "@/features/testing/cases/test-cases";

const views = [
  { id: "inspect", label: "抓包调试", icon: Activity },
  { id: "request", label: "API 请求", icon: Send },
  { id: "test", label: "接口测试", icon: Gauge },
  { id: "cases", label: "测试用例", icon: ListChecks },
] as const;

const viewTabs = views.map(({ id, label, icon: Icon }) => ({ id, label, icon: <Icon className="size-3.5" aria-hidden="true" /> }));

const codeLanguages = [
  { id: "curl", label: "cURL" },
  { id: "fetch", label: "JavaScript fetch" },
  { id: "python", label: "Python requests" },
] as const;

const menuItemClass = "flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 outline-none focus:bg-muted data-[disabled]:pointer-events-none data-[disabled]:opacity-45";

type KeyValueRow = { id: string; name: string; value: string };
const keyValueRow = (name = "", value = ""): KeyValueRow => ({ id: crypto.randomUUID(), name, value });

export type TestingView = (typeof views)[number]["id"];
type View = TestingView;

interface TestRun {
  name: string;
  assertions: Assertion[];
  outcome: Outcome;
}

function requestName(draft: RequestDraft): string {
  return draft.name.trim() || "未命名";
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

const managedHeaderPattern = /(^|\n)\s*(?:host|connection|content-length|keep-alive|proxy-authorization|te|trailer|transfer-encoding|upgrade)\s*:/i;

export function TestingPage({ visible = true, view: controlledView, onViewChange }: {
  visible?: boolean;
  view?: TestingView;
  onViewChange?: (view: TestingView) => void;
}) {
  const [localView, setLocalView] = useState<View>("request");
  const view = controlledView ?? localView;
  const setView = (next: View) => {
    if (onViewChange) onViewChange(next);
    else setLocalView(next);
  };
  const [firstDraft] = useState(newDraft);
  const [drafts, setDrafts] = useState([firstDraft]);
  const [activeId, setActiveId] = useState(firstDraft.id);
  const [results, setResults] = useState<Record<string, Outcome | undefined>>({});
  const [loadingId, setLoadingId] = useState<string | null>(null);
  const [captures, setCaptures] = useState<CaptureEntry[]>([]);
  const [captureActive, setCaptureActive] = useState(false);
  const captureScope = useRef({ active: false });
  const [cases, setCases] = useState(readCases);
  const [reports, setReports] = useState(readCaseReports);
  const reportsRef = useRef(reports);
  reportsRef.current = reports;
  const [environmentState, setEnvironmentState] = useState(readEnvironments);
  const environmentRef = useRef(environmentState);
  const variables = useMemo(() => activeVariables(environmentState), [environmentState]);
  const activeEnvName = activeEnvironment(environmentState)?.name ?? "默认环境";
  const [cookies, setCookies] = useState<StoredCookie[]>(readCookies);
  const cookiesRef = useRef(cookies);
  const [batchRunning, setBatchRunning] = useState(false);
  const [runOptions, setRunOptions] = useState<RunOptions>({ retries: 0, stopOnFailure: false });
  const [suiteProgress, setSuiteProgress] = useState<{ total: number; results: CaseResult[]; stopping: boolean }>();
  const batch = useRef<{ stopped: boolean } | null>(null);
  const requestRunning = useRef(false);
  const [caseOpen, setCaseOpen] = useState(false);
  const [caseName, setCaseName] = useState("");
  const [caseGroup, setCaseGroup] = useState<CaseGroup>("positive");
  const [caseError, setCaseError] = useState("");
  const [assertions, setAssertions] = useState<Assertion[]>(() => [newAssertion("status")]);
  const [extractions, setExtractions] = useState<Extraction[]>([]);
  const [testRun, setTestRun] = useState<TestRun | null>(null);
  const [assertionsOpen, setAssertionsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importValue, setImportValue] = useState("");
  const [importError, setImportError] = useState("");
  const [rawOpen, setRawOpen] = useState(false);
  const [rawValue, setRawValue] = useState("");
  const [rawError, setRawError] = useState("");
  const [saveOpen, setSaveOpen] = useState(false);
  const [saveName, setSaveName] = useState("");
  const [collectionOpen, setCollectionOpen] = useState(false);
  const [savedRequests, setSavedRequests] = useState(readSavedRequests);
  const [collectionSearch, setCollectionSearch] = useState("");
  const [editingSavedId, setEditingSavedId] = useState<string>();
  const [editingSavedName, setEditingSavedName] = useState("");
  const collectionFileInput = useRef<HTMLInputElement>(null);
  const [codeOpen, setCodeOpen] = useState(false);
  const [codeLang, setCodeLang] = useState<CodeLanguage>("curl");
  const [codeText, setCodeText] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historySearch, setHistorySearch] = useState("");
  const [history, setHistory] = useState<RequestHistoryEntry[]>(() => readRequestHistory().map((entry) => ({ ...entry, url: maskUrl(entry.url) })));
  const [cookieOpen, setCookieOpen] = useState(false);
  const [cookieTab, setCookieTab] = useState<"jar" | "request">("request");
  const [cookieRows, setCookieRows] = useState<KeyValueRow[]>([]);
  const [cookieError, setCookieError] = useState("");
  const [variablesOpen, setVariablesOpen] = useState(false);
  const [variableRows, setVariableRows] = useState<KeyValueRow[]>([]);
  const [variableError, setVariableError] = useState("");
  const [focusResponse, setFocusResponse] = useState(false);
  const testingRoot = useRef<HTMLElement>(null);
  const requestForm = useRef<HTMLFormElement>(null);
  const urlInput = useRef<HTMLInputElement>(null);

  const draft = drafts.find(({ id }) => id === activeId) ?? drafts[0];
  const result = results[draft.id];
  const visibleSavedRequests = savedRequests.filter((entry) => {
    const search = collectionSearch.trim().toLowerCase();
    return !search || `${entry.name} ${entry.draft.method} ${entry.draft.url}`.toLowerCase().includes(search);
  });
  const visibleHistory = history.filter((entry) => {
    const search = historySearch.trim().toLowerCase();
    return !search || `${entry.name} ${entry.method} ${entry.url}`.toLowerCase().includes(search);
  });

  const updateEnvironmentState = (next: EnvironmentState): Promise<boolean> => {
    environmentRef.current = next;
    setEnvironmentState(next);
    return writeTestingSection("environments", next).then((ok) => {
      if (!ok) toast.error("环境变量无法保存到本机。");
      return ok;
    });
  };

  const updateActiveVariables = (nextVariables: Environment) => {
    const current = environmentRef.current;
    return updateEnvironmentState({
      ...current,
      environments: current.environments.map((entry) => entry.id === current.activeId ? { ...entry, variables: nextVariables } : entry),
    });
  };

  const updateCookies = (next: StoredCookie[]) => {
    cookiesRef.current = next;
    setCookies(next);
    void writeTestingSection("cookies", next).then((ok) => {
      if (!ok) toast.error("Cookie Jar 无法保存到本机。");
    });
  };

  useEffect(() => {
    if (!visible || view !== "request") return;
    const onShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (!(event.target instanceof Node) || !testingRoot.current?.contains(event.target)) return;
      if (caseOpen || importOpen || saveOpen || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (event.key.toLowerCase() === "s" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        if (draft.url.trim()) {
          setSaveName(requestName(draft));
          setSaveOpen(true);
        } else {
          toast.info("请先填写请求 URL");
        }
        return;
      }
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        requestForm.current?.requestSubmit();
      }
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [visible, view, caseOpen, importOpen, saveOpen, draft]);

  const addDraft = (next = newDraft()) => {
    setDrafts((current) => [...current, next]);
    setActiveId(next.id);
    setFocusResponse(false);
    requestAnimationFrame(() => urlInput.current?.focus());
  };

  const updateDraft = (patch: Partial<RequestDraft>) => {
    setDrafts((current) => current.map((entry) => entry.id === draft.id ? { ...entry, ...patch } : entry));
  };

  const closeDraft = (id: string) => {
    const index = drafts.findIndex((entry) => entry.id === id);
    const remaining = drafts.filter((entry) => entry.id !== id);
    if (remaining.length === 0) remaining.push(newDraft());
    setDrafts(remaining);
    if (activeId === id) setActiveId(remaining[Math.min(index, remaining.length - 1)].id);
    setResults((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  };

  const execute = async (target: RequestDraft, activityId = target.id, variableOverride?: Environment): Promise<Outcome> => {
    let request;
    try {
      request = mergeCookies(buildRequest(resolveDraft(target, variableOverride ?? variables)), cookiesRef.current);
    } catch (error) {
      return { error: message(error) };
    }

    let outcome: Outcome;
    setLoadingId(activityId);
    requestRunning.current = true;
    const scope = captureScope.current;
    const at = new Date();
    try {
      const response = await sendRequest(request);
      outcome = { response };
      const nextCookies = collectSetCookies(cookiesRef.current, request.url, response);
      if (nextCookies !== cookiesRef.current) updateCookies(nextCookies);
    } catch (error) {
      outcome = { error: message(error) };
    } finally {
      requestRunning.current = false;
      setLoadingId(null);
    }
    if (scope.active && scope === captureScope.current) {
      const entry = createCaptureEntry(request, outcome, at);
      setCaptures((current) => [entry, ...current].slice(0, 100));
    }
    return outcome;
  };

  const recordHistory = (target: RequestDraft) => {
    if (!target.url.trim() || isCurl(target.url)) return;
    const entry: RequestHistoryEntry = {
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      name: requestName(target),
      method: target.method,
      url: maskUrl(target.url.trim()),
    };
    const next = [entry, ...history].slice(0, 50);
    setHistory(next);
    void writeTestingSection("request_history", next).then((ok) => {
      if (!ok) toast.error("请求历史无法保存到本机。");
    });
  };

  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (requestRunning.current || batch.current) return;
    if (isCurl(draft.url)) {
      applyCurl(draft.url);
      return;
    }
    const outcome = await execute(draft);
    recordHistory(draft);
    setResults((current) => ({ ...current, [draft.id]: outcome }));
  };

  const resetDraft = () => {
    const fresh = newDraft();
    updateDraft({ ...fresh, id: draft.id });
    setResults((current) => ({ ...current, [draft.id]: undefined }));
    toast.success("已重置请求");
  };

  const clearDraft = () => {
    updateDraft({
      url: "", params: [], headers: [], bodyType: "none", body: "", bodyFields: [], bodyFile: undefined,
      authType: "none", token: "", username: "", password: "", authHeaderName: "",
    });
    setResults((current) => ({ ...current, [draft.id]: undefined }));
    toast.success("已清除请求内容");
  };

  const downloadResponse = () => {
    const response = result?.response;
    if (!response) return;
    const json = response.headers.some(({ name, value }) => name.toLowerCase() === "content-type" && value.toLowerCase().includes("json"));
    downloadFile(json ? "response.json" : "response.txt", response.body, json ? "application/json" : "text/plain;charset=utf-8");
  };

  const applyRaw = (value: string) => {
    try {
      const imported = parseRawRequest(value);
      updateDraft({ ...imported, id: draft.id, name: draft.name });
      setRawOpen(false);
      setRawError("");
      setResults((current) => ({ ...current, [draft.id]: undefined }));
      toast.success(managedHeaderPattern.test(value) ? "已导入报文，已忽略由客户端管理的请求头" : "已导入报文");
    } catch (error) {
      setRawError(message(error));
    }
  };

  const exportCurlToClipboard = async () => {
    try {
      const curl = exportCurl(draft);
      if (!navigator.clipboard) throw new Error("当前环境不支持剪贴板。");
      await navigator.clipboard.writeText(curl);
      toast.success("已复制 cURL 到剪贴板");
    } catch (error) {
      toast.error(message(error));
    }
  };

  const openCode = (language: CodeLanguage) => {
    try {
      setCodeLang(language);
      setCodeText(generateCode(draft, language));
      setCodeOpen(true);
    } catch (error) {
      toast.error(message(error));
    }
  };

  const changeCodeLang = (language: CodeLanguage) => {
    try {
      setCodeLang(language);
      setCodeText(generateCode(draft, language));
    } catch (error) {
      toast.error(message(error));
    }
  };

  const copyCode = async () => {
    try {
      if (!navigator.clipboard) throw new Error("当前环境不支持剪贴板。");
      await navigator.clipboard.writeText(codeText);
      toast.success("已复制代码");
    } catch (error) {
      toast.error(message(error));
    }
  };

  const openSaveRequest = () => {
    setSaveName(requestName(draft));
    setSaveOpen(true);
  };

  const saveRequestToCollection = async () => {
    try {
      const name = saveName.trim();
      if (!name) throw new Error("请输入请求名称。");
      if (savedRequests.length >= 100) throw new Error("我的集合已达到 100 条上限，请先删除部分请求。");
      const snapshot = snapshotCaseDraft(draft, variables);
      const entry: SavedRequest = { id: crypto.randomUUID(), name, at: new Date().toISOString(), draft: { ...snapshot, name } };
      const next = [entry, ...savedRequests];
      if (!(await writeTestingSection("saved_requests", next))) throw new Error("集合无法保存到本机。");
      setSavedRequests(next);
      setSaveOpen(false);
      toast.success("已保存到我的集合");
    } catch (error) {
      toast.error(message(error));
    }
  };

  const removeSavedRequest = async (id: string) => {
    const next = savedRequests.filter((entry) => entry.id !== id);
    if (!(await writeTestingSection("saved_requests", next))) {
      toast.error("无法保存集合到本机。");
      return;
    }
    setSavedRequests(next);
    if (editingSavedId === id) setEditingSavedId(undefined);
  };

  const renameSavedRequest = async (id: string) => {
    const name = editingSavedName.trim();
    if (!name) {
      toast.error("请输入请求名称。");
      return;
    }
    const next = savedRequests.map((entry) => entry.id === id ? { ...entry, name, draft: { ...entry.draft, name } } : entry);
    if (!(await writeTestingSection("saved_requests", next))) {
      toast.error("无法保存集合到本机。");
      return;
    }
    setSavedRequests(next);
    setEditingSavedId(undefined);
    setEditingSavedName("");
    toast.success("已重命名请求");
  };

  const importCollection = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > 2_000_000) throw new Error("集合文件不能超过 2 MB。");
      const parsed = parseSavedRequests(await file.text());
      const available = Math.max(0, 100 - savedRequests.length);
      const accepted = parsed.requests.slice(0, available);
      const dropped = parsed.requests.length - accepted.length;
      if (!accepted.length) {
        toast.error(`已有 ${savedRequests.length} 条请求，已达到 100 条上限，无法继续导入。`);
        return;
      }
      const next = [...accepted, ...savedRequests];
      if (!(await writeTestingSection("saved_requests", next))) throw new Error("集合无法保存到本机。");
      setSavedRequests(next);
      toast.success(`已导入 ${accepted.length} 条请求${dropped ? `，因达到 100 条上限跳过 ${dropped} 条` : ""}${parsed.skipped ? `，跳过 ${parsed.skipped} 条无效或超限记录` : ""}`);
    } catch (error) {
      toast.error(message(error));
    }
  };

  const exportCollection = () => {
    try {
      downloadFile(`ybox-collection-${Date.now()}.json`, exportSavedRequests(savedRequests), "application/json");
      toast.success(`已导出 ${savedRequests.length} 条请求`);
    } catch (error) {
      toast.error(message(error));
    }
  };

  const openSavedRequest = (entry: SavedRequest) => {
    addDraft({ ...entry.draft, id: crypto.randomUUID(), name: entry.name });
    setCollectionOpen(false);
    setView("request");
  };

  const restoreHistory = (entry: RequestHistoryEntry) => {
    updateDraft({ method: entry.method, url: entry.url, name: entry.name === "未命名" ? "" : entry.name });
    setResults((current) => ({ ...current, [draft.id]: undefined }));
    setHistoryOpen(false);
    toast.success("已恢复请求");
  };

  const clearHistory = () => {
    setHistory([]);
    void writeTestingSection("request_history", []).then((ok) => {
      if (!ok) toast.error("请求历史无法保存到本机。");
    });
  };

  const openCookies = () => {
    const header = draft.headers.find(({ name, enabled }) => enabled && name.trim().toLowerCase() === "cookie");
    const rows = header ? header.value.split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
      const index = part.indexOf("=");
      return index <= 0 ? keyValueRow(part, "") : keyValueRow(part.slice(0, index).trim(), part.slice(index + 1).trim());
    }) : [];
    setCookieRows([...rows, keyValueRow()]);
    setCookieError("");
    setCookieTab(cookiesRef.current.length ? "jar" : "request");
    setCookieOpen(true);
  };

  const removeJarCookie = (target: StoredCookie) => {
    const current = cookiesRef.current;
    const index = current.indexOf(target);
    if (index < 0) return;
    updateCookies([...current.slice(0, index), ...current.slice(index + 1)]);
  };

  const saveCookies = () => {
    const pairs = cookieRows.map(({ name, value }) => ({ name: name.trim(), value: value.trim() })).filter(({ name }) => name);
    if (pairs.some(({ name, value }) => /[;\r\n]/.test(name) || /[\r\n]/.test(value))) {
      setCookieError("Cookie 名称不能包含分号或换行，值不能包含换行。");
      return;
    }
    const value = pairs.map(({ name, value: item }) => item ? `${name}=${item}` : name).join("; ");
    const headers = draft.headers.filter(({ name }) => name.trim().toLowerCase() !== "cookie");
    if (value) headers.push({ id: crypto.randomUUID(), enabled: true, name: "Cookie", value });
    updateDraft({ headers });
    setCookieOpen(false);
    toast.success(value ? "已更新 Cookie" : "已清除 Cookie");
  };

  const openVariables = () => {
    setVariableRows([...Object.entries(variables).map(([name, value]) => keyValueRow(name, value)), keyValueRow()]);
    setVariableError("");
    setVariablesOpen(true);
  };

  const saveVariables = async () => {
    const defined = variableRows.map(({ name, value }) => [name.trim(), value] as const).filter(([name, value]) => name || value);
    if (defined.some(([name]) => !variableNamePattern.test(name))) {
      setVariableError("变量名请以字母或下划线开头，可包含字母、数字、下划线、点和连字符。");
      return;
    }
    if (new Set(defined.map(([name]) => name)).size !== defined.length) {
      setVariableError("变量名不能重复。");
      return;
    }
    if (defined.length > 50) {
      setVariableError("当前环境最多支持 50 个变量。");
      return;
    }
    if (await updateActiveVariables(Object.fromEntries(defined))) {
      setVariablesOpen(false);
      toast.success(`已保存环境「${activeEnvName}」的变量`);
    }
  };

  const applyCurl = (value: string) => {
    try {
      const imported = importCurl(value);
      updateDraft({ ...imported, id: draft.id, name: draft.name });
      setImportOpen(false);
      setImportError("");
      setResults((current) => ({ ...current, [draft.id]: undefined }));
      toast.success(managedHeaderPattern.test(value) ? "已导入请求，已忽略由客户端管理的请求头" : "已导入请求");
    } catch (error) {
      setImportOpen(true);
      setImportValue(value);
      setImportError(message(error));
    }
  };

  const paste = (event: ClipboardEvent<HTMLInputElement>) => {
    const value = event.clipboardData.getData("text/plain");
    if (!isCurl(value)) return;
    event.preventDefault();
    applyCurl(value);
  };

  const getCheckedAssertions = () => {
    const error = validateAssertions(assertions);
    if (error) throw new Error(error);
    return cloneAssertions(assertions);
  };

  const persistCases = async (next: SavedCase[]): Promise<boolean> => {
    try {
      if (!(await writeTestingSection("cases", next))) throw new Error("无法保存测试用例");
      setCases(next);
      return true;
    } catch {
      toast.error("无法保存测试用例到本机。");
      return false;
    }
  };

  const applyReports = (next: CaseReport[]) => {
    reportsRef.current = next;
    setReports(next);
  };

  const persistReports = async (next: CaseReport[], failureMessage = "报告无法保存到本机。"): Promise<boolean> => {
    applyReports(next);
    const ok = await writeTestingSection("reports", next);
    if (!ok) toast.error(failureMessage);
    return ok;
  };

  const updateCase = async (entry: SavedCase): Promise<boolean> => {
    const ok = await persistCases(cases.map((item) => item.id === entry.id ? entry : item));
    if (ok) toast.success("已更新测试用例");
    return ok;
  };

  const importCases = async (entries: SavedCase[], skipped: number) => {
    const available = Math.max(0, 500 - cases.length);
    const accepted = entries.slice(0, available);
    const dropped = entries.length - accepted.length;
    if (!accepted.length) {
      toast.error(`已有 ${cases.length} 条用例，已达到 500 条上限，无法继续导入。`);
      return;
    }
    if (await persistCases([...accepted, ...cases])) {
      toast.success(`已导入 ${accepted.length} 条测试用例${dropped ? `，因达到 500 条上限跳过 ${dropped} 条` : ""}${skipped ? `，跳过 ${skipped} 条无效或超限记录` : ""}`);
    }
  };

  const duplicateCase = (entry: SavedCase) => {
    if (cases.length >= 500) {
      toast.error("测试用例已达到 500 条上限，请先删除部分用例。");
      return;
    }
    void persistCases([{ ...entry, id: crypto.randomUUID(), name: `${entry.name} 副本` }, ...cases]);
  };

  const deleteReport = (id: string) => {
    void persistReports(reportsRef.current.filter((report) => report.id !== id));
  };

  const clearReports = () => {
    void persistReports([]);
  };

  const openCaseDialog = () => {
    setCaseName(requestName(draft));
    setCaseGroup("positive");
    setCaseError("");
    setExtractions([]);
    setCaseOpen(true);
  };

  const saveCase = async () => {
    try {
      const name = caseName.trim();
      if (!name) throw new Error("请输入用例名称。");
      if (!draft.url.trim()) throw new Error("请先填写请求地址。");
      if (cases.length >= 500) throw new Error("测试用例已达到 500 条上限，请先删除部分用例。");
      const checked = getCheckedAssertions();
      const extractionError = validateExtractions(extractions);
      if (extractionError) throw new Error(extractionError);
      const checkedExtractions = cloneExtractions(extractions);
      const statusAssertion = checked.find((item) => item.type === "status");
      const textAssertion = checked.find((item) => item.type === "text");
      const durationAssertion = checked.find((item) => item.type === "duration");
      const next: SavedCase = {
        id: crypto.randomUUID(),
        name,
        group: caseGroup,
        draft: snapshotCaseDraft(draft, variables),
        assertions: checked,
        extractions: checkedExtractions.length ? checkedExtractions : undefined,
        expectedStatus: statusAssertion?.type === "status" ? Number(statusAssertion.min) : 200,
        expectedText: textAssertion?.type === "text" ? textAssertion.value : "",
        expectedDurationMs: durationAssertion?.type === "duration" ? Math.round(Number(durationAssertion.maxMs)) : undefined,
      };
      if (await persistCases([next, ...cases])) {
        setCaseError("");
        setCaseOpen(false);
        toast.success("已保存测试用例");
      }
    } catch (error) {
      setCaseError(message(error));
    }
  };

  const runSavedCases = async (entries: SavedCase[], runningAll: boolean, dataRows?: DataRow[]) => {
    if (requestRunning.current || batch.current || !entries.length) return;
    const run = { stopped: false };
    batch.current = run;
    const options = runOptions;
    const rows: Array<DataRow | undefined> = dataRows?.length ? dataRows : [undefined];
    const total = entries.length * rows.length;
    setBatchRunning(runningAll);
    if (runningAll) setSuiteProgress({ total, results: [], stopping: false });
    const results: CaseResult[] = [];
    const date = new Date().toISOString();
    let stoppedByFailure = false;
    let runVariables: Environment = { ...variables };
    try {
      for (let rowIndex = 0; rowIndex < rows.length; rowIndex += 1) {
        if (run.stopped) break;
        const row = rows[rowIndex];
        if (row) runVariables = { ...variables, ...row };
        for (const entry of entries) {
          if (run.stopped) break;
          let result: CaseResult | undefined;
          let lastOutcome: Outcome | undefined;
          let attempts = 0;
          while (!run.stopped) {
            attempts += 1;
            const outcome = await execute(entry.draft, entry.id, runVariables);
            lastOutcome = outcome;
            result = { ...evaluateCase(entry, outcome), attempts };
            if (result.state === "passed" || attempts > options.retries || run.stopped) break;
          }
          if (!result) break;
          if (lastOutcome?.response && entry.extractions?.length) {
            const applied = applyExtractions(entry.extractions, lastOutcome.response, runVariables);
            runVariables = applied.variables;
            result.extractions = applied.outcomes;
            if (!row) {
              const current = environmentRef.current;
              void updateEnvironmentState({
                ...current,
                environments: current.environments.map((item) => item.id === current.activeId ? { ...item, variables: runVariables } : item),
              });
            }
          }
          if (row) {
            result = {
              ...result,
              id: `${entry.id}#${rowIndex + 1}`,
              caseId: entry.id,
              dataRow: rowIndex + 1,
              data: maskDataRow(row),
            };
          }
          results.push(result);
          if (runningAll) setSuiteProgress({ total, results: [...results], stopping: run.stopped });
          if (options.stopOnFailure && result.state === "failed") {
            stoppedByFailure = true;
            run.stopped = true;
            break;
          }
        }
      }
    } finally {
      batch.current = null;
      setBatchRunning(false);
      setSuiteProgress(undefined);
      const report: CaseReport = sanitizeReport({
        id: crypto.randomUUID(),
        date,
        total,
        results,
        options,
        ...(dataRows?.length ? { dataRows: dataRows.length } : {}),
      });
      const next = [report, ...reportsRef.current].slice(0, 30);
      await persistReports(next, "报告已生成，但无法保存到本机。");
      if (stoppedByFailure) toast.info("用例失败，已按策略停止后续运行");
    }
  };

  const runCurrentCase = async () => {
    if (requestRunning.current || batch.current) return;
    try {
      const checked = getCheckedAssertions();
      setTestRun(null);
      const outcome = await execute(draft);
      setTestRun({ name: requestName(draft), assertions: checked, outcome });
    } catch (error) {
      toast.error(message(error));
    }
  };

  const importCaptures = (entries: CaptureEntry[]) => {
    setCaptures((current) => [...entries, ...current].slice(0, 100));
  };

  const replayCapture = (entry: CaptureEntry) => {
    const base = newDraft();
    const filtered = stripClientManagedHeaders(entry.request.headers);
    const ignoredManaged = filtered.length !== entry.request.headers.length;
    const headers = filtered.map(({ name, value }) => ({ id: crypto.randomUUID(), enabled: true, name, value }));
    const contentType = entry.request.headers.find(({ name }) => name.toLowerCase() === "content-type")?.value.toLowerCase() ?? "";
    let bodyType: RequestDraft["bodyType"] = "none";
    let body = entry.request.body ?? "";
    if (entry.request.body !== undefined) {
      if (contentType.includes("json")) bodyType = "json";
      else if (contentType.includes("xml")) bodyType = "xml";
      else if (contentType.startsWith("text/")) bodyType = "text";
      else bodyType = "raw";
    }
    addDraft({ ...base, method: entry.request.method, url: entry.request.url, headers, bodyType, body });
    setView("request");
    const masked = entry.request.url.includes("••••••••")
      || entry.request.headers.some(({ value }) => value.includes("••••••••"))
      || entry.request.body?.includes("••••••••") === true;
    const notes = [masked ? "脱敏字段请重新填写" : "", ignoredManaged ? "已忽略由客户端管理的请求头" : ""].filter(Boolean);
    toast.success(notes.length ? `已在 API 请求中打开，${notes.join("；")}` : "已在 API 请求中打开");
  };

  return (
    <section ref={testingRoot} className="@container flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-panel" aria-label="测试工作台">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 border-b border-border px-1 @min-[620px]:flex-nowrap @min-[620px]:px-2">
        <div className="min-w-0 [&>div]:border-b-0"><PanelTabs tabs={viewTabs} active={view} onChange={setView} /></div>
        {captureActive && (
          <button type="button" onClick={() => setView("inspect")} className="mr-2 flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium text-success hover:bg-success-soft">
            <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />记录中 · {captures.length}
          </button>
        )}
      </header>

      <div className={cn("flex min-h-0 flex-1 flex-col", view !== "request" && "hidden")}>
          <RequestStrip drafts={drafts} activeId={draft.id} loadingId={loadingId} onOpen={setActiveId} onClose={closeDraft} onAdd={() => addDraft()} />
          <form ref={requestForm} className="shrink-0 space-y-2 border-b border-border bg-panel px-3 py-2.5 @min-[800px]:px-4" onSubmit={(event) => void send(event)}>
            <div className="flex min-w-0 items-center gap-1.5">
              <Pencil className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <input
                className="h-7 min-w-24 max-w-[28ch] flex-1 rounded-md border border-transparent bg-transparent px-1 text-[13px] font-semibold placeholder:text-muted-foreground hover:border-border focus:border-border focus:outline-none"
                aria-label="请求名称"
                value={draft.name}
                onChange={(event) => updateDraft({ name: event.target.value })}
                placeholder="未命名"
              />
            </div>
            <div className="flex min-w-0 items-stretch gap-2">
              <div className="flex min-w-0 flex-1 items-stretch rounded-lg border border-border bg-panel focus-within:border-border-strong">
                <Dropdown.Root>
                  <Dropdown.Trigger asChild>
                    <button
                      type="button"
                      aria-label="HTTP 方法"
                      className="flex w-[96px] shrink-0 items-center justify-between gap-1 self-stretch border-r border-border px-3 font-mono text-xs font-bold outline-none transition-colors hover:bg-muted/50 focus-visible:bg-muted/50"
                    >
                      <span className={methodColor(draft.method)}>{draft.method}</span>
                      <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    </button>
                  </Dropdown.Trigger>
                  <Dropdown.Portal>
                    <Dropdown.Content align="start" sideOffset={4} className="z-40 min-w-32 rounded-lg border border-border bg-panel p-1 text-xs shadow-lg">
                      <Dropdown.RadioGroup value={draft.method} onValueChange={(value) => updateDraft({ method: value as HttpMethod })}>
                        {methods.map((method) => (
                          <Dropdown.RadioItem
                            key={method}
                            value={method}
                            className={cn("flex cursor-pointer items-center rounded-md px-2.5 py-2 font-mono font-bold outline-none data-[highlighted]:bg-muted", methodColor(method))}
                          >
                            {method}
                          </Dropdown.RadioItem>
                        ))}
                      </Dropdown.RadioGroup>
                    </Dropdown.Content>
                  </Dropdown.Portal>
                </Dropdown.Root>
                <div className="relative min-w-0 flex-1">
                  <input
                    ref={urlInput}
                    aria-label="请求 URL"
                    placeholder="输入请求 URL，或粘贴 cURL"
                    spellCheck={false}
                    className="h-9 w-full min-w-0 bg-transparent pr-8 pl-3 text-xs outline-none placeholder:text-muted-foreground"
                    value={draft.url}
                    onChange={(event) => updateDraft({ url: event.target.value })}
                    onPaste={paste}
                  />
                  {draft.url && (
                    <button
                      type="button"
                      aria-label="清空 URL"
                      title="清空 URL"
                      onClick={() => {
                        updateDraft({ url: "" });
                        urlInput.current?.focus();
                      }}
                      className="absolute top-1/2 right-2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <X className="size-3.5" />
                    </button>
                  )}
                </div>
              </div>
              <Button type="submit" variant="default" className="h-9 gap-1.5 px-3" aria-keyshortcuts="Control+Enter Meta+Enter" title="发送请求（Ctrl+Enter，地址栏按 Enter 也可发送）" disabled={Boolean(loadingId) || batchRunning || !draft.url.trim()}>
                {loadingId === draft.id ? <LoaderCircle className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
                {loadingId === draft.id ? "发送中…" : "发送"}
              </Button>
              <Dropdown.Root>
                <Dropdown.Trigger asChild><Button className="h-9" aria-label="更多请求操作">更多</Button></Dropdown.Trigger>
                <Dropdown.Portal>
                  <Dropdown.Content align="end" sideOffset={5} className="z-40 min-w-48 rounded-lg border border-border bg-panel p-1 text-xs shadow-lg">
                    <Dropdown.Item disabled={!result?.response} className={menuItemClass} onSelect={downloadResponse}>
                      <Download className="size-3.5" />下载响应
                    </Dropdown.Item>
                    <Dropdown.Item className={menuItemClass} onSelect={resetDraft}>
                      <RotateCcw className="size-3.5" />重置
                    </Dropdown.Item>
                    <Dropdown.Item className={menuItemClass} onSelect={clearDraft}>
                      <Eraser className="size-3.5" />清除
                    </Dropdown.Item>
                    <Dropdown.Separator className="-mx-1 my-1 h-px bg-border" />
                    <Dropdown.Item className={menuItemClass} onSelect={() => { setRawValue(""); setRawError(""); setRawOpen(true); }}>
                      <FileText className="size-3.5" />导入报文
                    </Dropdown.Item>
                    <Dropdown.Item className={menuItemClass} onSelect={() => { setImportValue(""); setImportError(""); setImportOpen(true); }}>
                      <Clipboard className="size-3.5" />导入 cURL
                    </Dropdown.Item>
                    <Dropdown.Item disabled={!draft.url.trim()} className={menuItemClass} onSelect={() => void exportCurlToClipboard()}>
                      <FileCode className="size-3.5" />导出 cURL
                    </Dropdown.Item>
                    <Dropdown.Item disabled={!draft.url.trim()} className={menuItemClass} onSelect={openSaveRequest}>
                      <Bookmark className="size-3.5" />保存<span className="ml-auto pl-3 text-[10px] font-normal text-muted-foreground">Ctrl+S</span>
                    </Dropdown.Item>
                    <Dropdown.Item className={menuItemClass} onSelect={() => setCollectionOpen(true)}>
                      <FolderOpen className="size-3.5" />我的集合
                    </Dropdown.Item>
                    <Dropdown.Item disabled={!draft.url.trim()} className={menuItemClass} onSelect={() => openCode("curl")}>
                      <Code className="size-3.5" />生成代码
                    </Dropdown.Item>
                    <Dropdown.Item className={menuItemClass} onSelect={() => { setView("test"); setAssertionsOpen(true); }}>
                      <FlaskConical className="size-3.5" />添加接口测试
                    </Dropdown.Item>
                    <Dropdown.Item disabled={!draft.url.trim()} className={menuItemClass} onSelect={openCaseDialog}>
                      <Save className="size-3.5" />生成测试用例
                    </Dropdown.Item>
                    <Dropdown.Item className={menuItemClass} onSelect={() => addDraft({ ...draft, id: crypto.randomUUID(), name: `${requestName(draft)} 副本` })}>
                      <Copy className="size-3.5" />复制到新标签
                    </Dropdown.Item>
                    <Dropdown.Separator className="-mx-1 my-1 h-px bg-border" />
                    <Dropdown.Item className={menuItemClass} onSelect={() => { setHistorySearch(""); setHistoryOpen(true); }}>
                      <History className="size-3.5" />请求历史
                    </Dropdown.Item>
                    <Dropdown.Item className={menuItemClass} onSelect={openCookies}>
                      <Cookie className="size-3.5" />管理 Cookie
                    </Dropdown.Item>
                    <Dropdown.Item className={menuItemClass} onSelect={openVariables}>
                      <Variable className="size-3.5" />环境变量
                    </Dropdown.Item>
                  </Dropdown.Content>
                </Dropdown.Portal>
              </Dropdown.Root>
              <Button
                variant="ghost"
                size="icon"
                className="h-9 w-8 shrink-0"
                onClick={() => setFocusResponse((value) => !value)}
                aria-pressed={focusResponse}
                aria-label={focusResponse ? "恢复请求与响应布局" : "专注响应"}
                title={focusResponse ? "恢复请求与响应布局" : "专注响应"}
              >
                {focusResponse ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />}
              </Button>
            </div>
          </form>
          <RequestSplit
            focusResponse={focusResponse}
            request={<RequestDetails key={draft.id} draft={draft} update={updateDraft} />}
            response={<ResponsePanel key={draft.id} result={result?.response} error={result?.error} loading={loadingId === draft.id} />}
          />
      </div>

      <div className={cn("flex min-h-0 flex-1 flex-col", view !== "inspect" && "hidden")}>
        <CaptureWorkspace
          active={captureActive}
          entries={captures}
          onToggle={() => {
            const active = !captureScope.current.active;
            captureScope.current = { active };
            setCaptureActive(active);
          }}
          onClear={() => {
            captureScope.current = { active: captureScope.current.active };
            setCaptures([]);
          }}
          onReplay={replayCapture}
          onImport={importCaptures}
        />
      </div>

      <div className={cn("flex min-h-0 flex-1 flex-col", (view !== "test" || assertionsOpen) && "hidden")}>
        <BenchmarkWorkspace onOpenAssertions={() => setAssertionsOpen(true)} draft={draft} variables={variables} />
      </div>
      {view === "test" && assertionsOpen && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
            <Button variant="ghost" size="sm" onClick={() => setAssertionsOpen(false)}><ArrowLeft className="size-3.5" />返回压测台</Button>
            <h2 className="text-xs font-semibold">请求断言</h2>
          </div>
          <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] @min-[655px]:grid-cols-[minmax(250px,1fr)_minmax(0,1.25fr)] @min-[655px]:grid-rows-1">
            <div className="min-w-0 overflow-auto border-b border-border p-4 @min-[655px]:border-r @min-[655px]:border-b-0">
              <div className="mb-4 flex items-center gap-2 rounded-lg border border-border bg-panel-subtle px-3 py-2.5 text-xs">
                <MethodLabel method={draft.method} /><span className="min-w-0 flex-1 truncate">{draft.url || "尚未设置请求地址"}</span>
                <Button variant="ghost" size="icon-sm" title="编辑请求" aria-label="编辑请求" onClick={() => setView("request")}><ChevronRight className="size-4" /></Button>
              </div>
              <AssertionEditor assertions={assertions} onChange={setAssertions} />
              <div className="mt-5 flex flex-wrap gap-2">
                <Button variant="default" onClick={() => void runCurrentCase()} disabled={!draft.url.trim() || Boolean(loadingId) || batchRunning}><FlaskConical className="size-3.5" />运行测试</Button>
                <Button onClick={openCaseDialog} disabled={!draft.url.trim()}><Save className="size-3.5" />保存用例</Button>
              </div>
            </div>
            {loadingId && !batchRunning ? <EmptyPanel>正在运行测试…</EmptyPanel> : testRun ? <TestRunPanel run={testRun} /> : <EmptyPanel>运行测试后在此查看断言结果</EmptyPanel>}
          </div>
        </div>
      )}

      <div className={cn("flex min-h-0 flex-1 flex-col", view !== "cases" && "hidden")}>
        <CasesWorkspace
          cases={cases}
          reports={reports}
          environments={environmentState}
          runningId={loadingId}
          batchRunning={batchRunning}
          progress={suiteProgress}
          runOptions={runOptions}
          onRunOptionsChange={setRunOptions}
          onAdd={() => {
            if (!draft.url.trim()) {
              toast.info("请先在 API 请求页填写请求地址");
              setView("request");
              return;
            }
            openCaseDialog();
          }}
          onOpen={(entry) => {
            addDraft({ ...entry.draft, id: crypto.randomUUID(), name: entry.name });
            setAssertions(cloneAssertions(caseAssertions(entry)));
            setView("request");
          }}
          onRun={(entry) => void runSavedCases([entry], false)}
          onRunAll={() => void runSavedCases(cases, true)}
          onRunVisible={(entries) => void runSavedCases(entries, true)}
          onRunDataRows={(entries, rows) => void runSavedCases(entries, true, rows)}
          onStop={() => {
            if (batch.current) batch.current.stopped = true;
            setSuiteProgress((current) => current && { ...current, stopping: true });
          }}
          onUpdate={updateCase}
          onDelete={(id) => void persistCases(cases.filter((entry) => entry.id !== id))}
          onDuplicate={duplicateCase}
          onImport={(entries, skipped) => void importCases(entries, skipped)}
          onDeleteReport={deleteReport}
          onClearReports={clearReports}
          onEnvironmentsChange={updateEnvironmentState}
        />
      </div>

      <Modal open={importOpen} onOpenChange={setImportOpen} title="导入 cURL" className="max-w-lg" footer={<Button variant="default" disabled={!importValue.trim()} onClick={() => applyCurl(importValue)}>导入</Button>}>
        <Textarea aria-label="cURL 命令" value={importValue} onChange={(event) => setImportValue(event.target.value)} className="min-h-32 resize-y font-mono" placeholder={'curl "https://example.com"'} />
        {importError && <p className="mt-2 text-xs text-danger" role="alert">{importError}</p>}
      </Modal>
      <Modal open={rawOpen} onOpenChange={setRawOpen} title="导入报文" className="max-w-lg" footer={<Button variant="default" disabled={!rawValue.trim()} onClick={() => applyRaw(rawValue)}>导入</Button>}>
        <Textarea aria-label="HTTP 请求报文" value={rawValue} onChange={(event) => setRawValue(event.target.value)} className="min-h-40 resize-y font-mono" placeholder={'GET https://example.com HTTP/1.1\nHost: example.com'} />
        {rawError && <p className="mt-2 text-xs text-danger" role="alert">{rawError}</p>}
      </Modal>
      <Modal open={saveOpen} onOpenChange={setSaveOpen} title="保存到我的集合" description="请求保存在当前设备，授权字段会从保存内容中移除。" className="max-w-md" footer={<Button variant="default" onClick={() => void saveRequestToCollection()}>保存</Button>}>
        <label className="grid gap-2 text-xs">请求名称<Input value={saveName} onChange={(event) => setSaveName(event.target.value)} /></label>
      </Modal>
      <Modal open={collectionOpen} onOpenChange={(open) => { setCollectionOpen(open); if (!open) { setEditingSavedId(undefined); setEditingSavedName(""); } }} title="我的集合" className="max-w-2xl">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <label className="relative min-w-40 flex-1">
            <Search className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-muted-foreground" />
            <Input className="h-8 pl-8" placeholder="搜索集合" aria-label="搜索我的集合" value={collectionSearch} onChange={(event) => setCollectionSearch(event.target.value)} />
          </label>
          <input ref={collectionFileInput} type="file" accept="application/json,.json" className="hidden" aria-hidden="true" onChange={(event) => void importCollection(event)} />
          <Button size="sm" onClick={() => collectionFileInput.current?.click()}>导入集合</Button>
          <Button size="sm" disabled={!savedRequests.length} onClick={exportCollection}>导出集合</Button>
        </div>
        {visibleSavedRequests.length ? (
          <ul className="max-h-80 space-y-2 overflow-auto">
            {visibleSavedRequests.map((entry) => (
              <li key={entry.id} className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs">
                <div className="min-w-0 flex-1">
                  {editingSavedId === entry.id ? (
                    <div className="flex items-center gap-2">
                      <MethodLabel method={entry.draft.method} />
                      <Input aria-label={`重命名 ${entry.name}`} className="h-7" value={editingSavedName} onChange={(event) => setEditingSavedName(event.target.value)} />
                    </div>
                  ) : (
                    <div className="flex items-center gap-2"><MethodLabel method={entry.draft.method} /><span className="truncate font-semibold">{entry.name}</span></div>
                  )}
                  <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{entry.draft.url}</p>
                </div>
                {editingSavedId === entry.id ? (
                  <>
                    <Button size="sm" variant="default" onClick={() => void renameSavedRequest(entry.id)}>保存</Button>
                    <Button size="sm" variant="ghost" onClick={() => setEditingSavedId(undefined)}>取消</Button>
                  </>
                ) : (
                  <>
                    <Button size="sm" onClick={() => openSavedRequest(entry)}>打开</Button>
                    <Button size="icon-sm" variant="ghost" aria-label={`重命名 ${entry.name}`} title="重命名" onClick={() => { setEditingSavedId(entry.id); setEditingSavedName(entry.name); }}><Pencil className="size-3.5" /></Button>
                    <Button size="icon-sm" variant="danger-ghost" aria-label={`删除 ${entry.name}`} onClick={() => void removeSavedRequest(entry.id)}><Trash2 className="size-3.5" /></Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : <p className="py-6 text-center text-xs text-muted-foreground">{savedRequests.length ? "没有匹配的请求" : "还没有保存的请求，可在「更多 → 保存」中添加。"}</p>}
      </Modal>
      <Modal open={codeOpen} onOpenChange={setCodeOpen} title="生成代码" className="max-w-2xl" footer={<Button variant="default" onClick={() => void copyCode()}><Copy className="size-3.5" />复制代码</Button>}>
        <div className="mb-3 flex flex-wrap gap-1" role="tablist" aria-label="代码语言">
          {codeLanguages.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={codeLang === id}
              onClick={() => changeCodeLang(id)}
              className={cn("rounded-md px-2.5 py-1 text-xs", codeLang === id ? "bg-muted font-semibold text-foreground" : "text-muted-foreground hover:bg-muted/50")}
            >
              {label}
            </button>
          ))}
        </div>
        <pre className="max-h-80 overflow-auto rounded-lg border border-border bg-panel-subtle p-3 font-mono text-[11px] leading-5 whitespace-pre-wrap break-all">{codeText}</pre>
      </Modal>
      <Modal
        open={historyOpen}
        onOpenChange={(open) => { setHistoryOpen(open); if (!open) setHistorySearch(""); }}
        title="请求历史"
        className="max-w-lg"
        footer={history.length ? <Button variant="danger-ghost" onClick={clearHistory}>清空历史</Button> : undefined}
      >
        {history.length ? (
          <>
            <div className="relative mb-3">
              <Search className="pointer-events-none absolute top-2.5 left-2.5 size-3.5 text-muted-foreground" />
              <Input type="search" className="h-8 pl-8" aria-label="搜索请求历史" placeholder="搜索名称、方法或 URL" value={historySearch} maxLength={256} onChange={(event) => setHistorySearch(event.target.value)} />
            </div>
            {visibleHistory.length ? (
              <ul className="max-h-80 space-y-2 overflow-auto">
                {visibleHistory.map((entry) => (
                  <li key={entry.id} className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <MethodLabel method={entry.method} />
                        <span className="truncate font-medium">{entry.name}</span>
                        <span className="ml-auto shrink-0 text-[10px] text-muted-foreground">{new Date(entry.at).toLocaleString("zh-CN")}</span>
                      </div>
                      <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">{entry.url}</p>
                    </div>
                    <Button size="sm" onClick={() => restoreHistory(entry)}>恢复</Button>
                  </li>
                ))}
              </ul>
            ) : <p className="py-6 text-center text-xs text-muted-foreground">没有匹配的历史记录</p>}
          </>
        ) : <p className="py-6 text-center text-xs text-muted-foreground">暂无请求历史，发送请求后会自动记录。</p>}
      </Modal>
      <Modal
        open={cookieOpen}
        onOpenChange={setCookieOpen}
        title="管理 Cookie"
        description="自动 Cookie 会保存响应 Set-Cookie 并在后续请求中按域、路径与安全策略携带；当前请求 Cookie 会写入请求头。"
        className="max-w-xl"
        footer={cookieTab === "request"
          ? <Button variant="default" onClick={saveCookies}>保存 Cookie</Button>
          : cookies.length ? <Button variant="danger-ghost" onClick={() => updateCookies([])}>清空 Cookie Jar</Button> : undefined}
      >
        <div className="mb-3 flex gap-1" role="tablist" aria-label="Cookie 管理视图">
          <button type="button" role="tab" aria-selected={cookieTab === "jar"} onClick={() => setCookieTab("jar")} className={cn("rounded-md px-2.5 py-1 text-xs", cookieTab === "jar" ? "bg-muted font-semibold text-foreground" : "text-muted-foreground hover:bg-muted/50")}>自动 Cookie ({cookies.length})</button>
          <button type="button" role="tab" aria-selected={cookieTab === "request"} onClick={() => setCookieTab("request")} className={cn("rounded-md px-2.5 py-1 text-xs", cookieTab === "request" ? "bg-muted font-semibold text-foreground" : "text-muted-foreground hover:bg-muted/50")}>当前请求 Cookie</button>
        </div>
        {cookieTab === "jar" ? (
          cookies.length ? (
            <ul className="max-h-80 space-y-2 overflow-auto">
              {cookies.map((cookie, index) => (
                <li key={`${cookie.domain}${cookie.path}${cookie.name}-${index}`} className="flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold">{cookie.name}</span>
                      <span className="min-w-0 break-all font-mono text-[11px] text-muted-foreground">{cookie.value}</span>
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                      {cookie.domain}{cookie.path}{cookie.secure ? " · Secure" : ""}{cookie.httpOnly ? " · HttpOnly" : ""}{cookie.expiresAt ? ` · 过期 ${new Date(cookie.expiresAt).toLocaleString("zh-CN")}` : ""}
                    </p>
                  </div>
                  <Button size="icon-sm" variant="danger-ghost" aria-label={`删除自动 Cookie ${cookie.name}`} onClick={() => removeJarCookie(cookie)}><Trash2 className="size-3.5" /></Button>
                </li>
              ))}
            </ul>
          ) : <p className="py-6 text-center text-xs text-muted-foreground">暂无自动保存的 Cookie，发送请求并收到 Set-Cookie 响应头后会出现在这里。</p>
        ) : (
          <>
            <div className="space-y-2">
              {cookieRows.map((row, index) => (
                <div key={row.id} className="flex items-center gap-2">
                  <Input aria-label={`Cookie 名称 ${index + 1}`} placeholder="名称" value={row.name} onChange={(event) => setCookieRows((rows) => rows.map((entry) => entry.id === row.id ? { ...entry, name: event.target.value } : entry))} />
                  <Input aria-label={`Cookie 值 ${index + 1}`} placeholder="值" value={row.value} onChange={(event) => setCookieRows((rows) => rows.map((entry) => entry.id === row.id ? { ...entry, value: event.target.value } : entry))} />
                  <Button size="icon-sm" variant="danger-ghost" aria-label={`删除 Cookie ${index + 1}`} onClick={() => setCookieRows((rows) => rows.filter((entry) => entry.id !== row.id))}><Trash2 className="size-3.5" /></Button>
                </div>
              ))}
              <Button size="sm" variant="secondary" onClick={() => setCookieRows((rows) => [...rows, keyValueRow()])}><Plus className="size-3.5" />添加 Cookie</Button>
            </div>
            {cookieError && <p className="mt-2 text-xs text-danger" role="alert">{cookieError}</p>}
          </>
        )}
      </Modal>
      <Modal open={variablesOpen} onOpenChange={setVariablesOpen} title="环境变量" description={`编辑当前环境「${activeEnvName}」的变量；在 URL、参数、请求头等位置使用 {{变量名}} 引用。多环境切换与导入导出请在「测试用例 → 环境变量」中操作。`} className="max-w-lg" footer={<Button variant="default" onClick={() => void saveVariables()}>保存变量</Button>}>
        <div className="space-y-2">
          {variableRows.map((row, index) => (
            <div key={row.id} className="flex items-center gap-2">
              <Input aria-label={`变量名 ${index + 1}`} placeholder="变量名" value={row.name} onChange={(event) => setVariableRows((rows) => rows.map((entry) => entry.id === row.id ? { ...entry, name: event.target.value } : entry))} />
              <Input aria-label={`变量值 ${index + 1}`} placeholder="值" value={row.value} onChange={(event) => setVariableRows((rows) => rows.map((entry) => entry.id === row.id ? { ...entry, value: event.target.value } : entry))} />
              <Button size="icon-sm" variant="danger-ghost" aria-label={`删除变量 ${index + 1}`} onClick={() => setVariableRows((rows) => rows.filter((entry) => entry.id !== row.id))}><Trash2 className="size-3.5" /></Button>
            </div>
          ))}
          <Button size="sm" variant="secondary" onClick={() => setVariableRows((rows) => [...rows, keyValueRow()])}><Plus className="size-3.5" />添加变量</Button>
        </div>
        {variableError && <p className="mt-2 text-xs text-danger" role="alert">{variableError}</p>}
      </Modal>
      <Modal
        open={caseOpen}
        onOpenChange={(open) => { setCaseOpen(open); if (!open) setCaseError(""); }}
        title="保存测试用例"
        description="用例保存在当前设备，授权字段会从用例中移除。"
        className="max-w-xl"
        footer={
          <>
            <Button variant="ghost" onClick={() => setCaseOpen(false)}>取消</Button>
            <Button variant="default" onClick={() => void saveCase()}>保存用例</Button>
          </>
        }
      >
        <div className="mb-4 rounded-lg border border-border bg-panel-subtle px-3 py-2.5 text-xs">
          <div className="flex min-w-0 items-center gap-2 font-medium text-foreground">
            <span className="shrink-0">当前请求</span>
            <MethodLabel method={draft.method} />
            <span className="min-w-0 flex-1 truncate font-mono text-[11px] font-normal text-muted-foreground" title={draft.url}>{draft.url || "未填写请求地址"}</span>
          </div>
          <p className="mt-1.5 text-[11px] leading-5 text-muted-foreground">将保存当前 API 请求草稿；授权信息与凭据字段会从用例中移除，可在下方配置断言与变量提取。</p>
        </div>
        <label className="mb-4 grid gap-2 text-xs">用例名称<Input value={caseName} onChange={(event) => setCaseName(event.target.value)} placeholder="例如：登录成功返回 token" /></label>
        <label className="mb-4 grid gap-2 text-xs">用例分组
          <Select value={caseGroup} onChange={(event) => setCaseGroup(event.target.value as CaseGroup)}>
            {caseGroups.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </Select>
        </label>
        <div className="mb-4">
          <h3 className="mb-2 text-xs font-semibold">断言</h3>
          <AssertionEditor assertions={assertions} onChange={setAssertions} />
        </div>
        <div>
          <h3 className="mb-2 text-xs font-semibold">后置变量提取（可选）</h3>
          <ExtractionEditor extractions={extractions} onChange={setExtractions} />
        </div>
        {caseError && <p className="mt-3 text-xs text-danger" role="alert">{caseError}</p>}
      </Modal>
    </section>
  );
}

function TestRunPanel({ run }: { run: TestRun }) {
  const { outcome, assertions } = run;
  const response = outcome.response;
  if (!response) return <ResponsePanel error={outcome.error} />;
  const outcomes = evaluateAssertions(assertions, response);
  return (
    <div className="min-h-0 min-w-0 overflow-auto p-4">
      <div className="mb-3 flex min-w-0 flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{run.name}</h2>
        <ResponseStatus response={response} />
      </div>
      <div className="space-y-2 text-xs" aria-label="断言结果">
        {outcomes.map((outcomeItem) => (
          <AssertionResult
            key={outcomeItem.id}
            passed={outcomeItem.passed}
            partial={outcomeItem.partial}
            description={outcomeItem.description}
            actual={outcomeItem.passed ? undefined : outcomeItem.sensitive ? mask : outcomeItem.actual}
          />
        ))}
      </div>
    </div>
  );
}

function AssertionResult({ passed, partial, description, actual }: { passed: boolean; partial?: boolean; description: string; actual?: string }) {
  const label = partial ? "内容截断" : passed ? "通过" : "失败";
  return (
    <div className="flex items-center gap-2 rounded-lg border border-border px-3 py-2">
      <span className="min-w-0 flex-1 break-all">{description}{actual ? ` · 实际：${actual}` : ""}</span>
      <span className={partial ? "text-warning" : passed ? "text-success" : "text-danger"}>{label}</span>
    </div>
  );
}
