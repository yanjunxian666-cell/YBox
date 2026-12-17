import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { ArrowLeft, ChevronRight, Clipboard, Copy, FlaskConical, Maximize2, Minimize2, Save } from "lucide-react";
import { useEffect, useRef, useState, type ClipboardEvent, type FormEvent } from "react";
import { toast } from "sonner";
import { cn } from "../lib/utils";
import { Button } from "../components/ui/Button";
import { Input, Select, Textarea } from "../components/ui/Input";
import { Modal } from "../components/ui/Modal";
import {
  buildRequest, importCurl, isCurl, methods, newDraft, sendRequest,
  type HttpMethod, type RequestDraft,
} from "../components/testing/http-client";
import {
  EmptyPanel, MethodLabel, PanelTabs, RequestDetails, RequestStrip, ResponsePanel, ResponseStatus,
} from "../components/testing/RequestEditor";
import { CaptureWorkspace, createCaptureEntry, type CaptureEntry } from "../components/testing/CaptureWorkspace";
import { BenchmarkWorkspace } from "../components/testing/BenchmarkWorkspace";
import { CasesWorkspace } from "../components/testing/CasesWorkspace";
import { RequestSplit } from "../components/testing/RequestSplit";
import {
  caseGroups, caseStorageKey, evaluateCase, readCaseReports, readCases, reportStorageKey, resolveDraft, snapshotCaseDraft,
  type CaseGroup, type CaseResult, type Environment, type Outcome, type SavedCase,
} from "../components/testing/test-cases";

const views = [
  { id: "request", label: "API 请求" },
  { id: "inspect", label: "抓包调试" },
  { id: "test", label: "接口测试" },
  { id: "cases", label: "测试用例" },
] as const;

export type TestingView = (typeof views)[number]["id"];
type View = TestingView;

interface TestRun {
  name: string;
  expectedStatus: number;
  expectedText: string;
  outcome: Outcome;
}

function requestName(draft: RequestDraft): string {
  return draft.name.trim() || "未命名";
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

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
  const [variables, setVariables] = useState<Environment>({});
  const [batchRunning, setBatchRunning] = useState(false);
  const [suiteProgress, setSuiteProgress] = useState<{ total: number; results: CaseResult[]; stopping: boolean }>();
  const batch = useRef<{ stopped: boolean } | null>(null);
  const requestRunning = useRef(false);
  const [caseOpen, setCaseOpen] = useState(false);
  const [caseName, setCaseName] = useState("");
  const [caseGroup, setCaseGroup] = useState<CaseGroup>("positive");
  const [expectedStatus, setExpectedStatus] = useState("200");
  const [expectedText, setExpectedText] = useState("");
  const [testRun, setTestRun] = useState<TestRun | null>(null);
  const [assertionsOpen, setAssertionsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importValue, setImportValue] = useState("");
  const [importError, setImportError] = useState("");
  const [focusResponse, setFocusResponse] = useState(false);
  const testingRoot = useRef<HTMLElement>(null);
  const requestForm = useRef<HTMLFormElement>(null);
  const urlInput = useRef<HTMLInputElement>(null);

  const draft = drafts.find(({ id }) => id === activeId) ?? drafts[0];
  const result = results[draft.id];

  useEffect(() => {
    if (!visible || view !== "request") return;
    const onShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
      if (!(event.target instanceof Node) || !testingRoot.current?.contains(event.target)) return;
      if (caseOpen || importOpen || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      requestForm.current?.requestSubmit();
    };
    window.addEventListener("keydown", onShortcut);
    return () => window.removeEventListener("keydown", onShortcut);
  }, [visible, view, caseOpen, importOpen]);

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

  const execute = async (target: RequestDraft, activityId = target.id): Promise<Outcome> => {
    let request;
    try {
      request = buildRequest(resolveDraft(target, variables));
    } catch (error) {
      return { error: message(error) };
    }

    let outcome: Outcome;
    setLoadingId(activityId);
    requestRunning.current = true;
    const scope = captureScope.current;
    const at = new Date();
    try {
      outcome = { response: await sendRequest(request) };
    } catch (error) {
      outcome = { error: message(error) };
    } finally {
      requestRunning.current = false;
      setLoadingId(null);
    }
    if (scope.active && scope === captureScope.current) {
      const entry = createCaptureEntry(request, outcome, at);
      setCaptures((current) => [entry, ...current].slice(0, 50));
    }
    return outcome;
  };

  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (requestRunning.current || batch.current) return;
    if (isCurl(draft.url)) {
      applyCurl(draft.url);
      return;
    }
    const outcome = await execute(draft);
    setResults((current) => ({ ...current, [draft.id]: outcome }));
  };

  const applyCurl = (value: string) => {
    try {
      const imported = importCurl(value);
      updateDraft({ ...imported, id: draft.id, name: draft.name });
      setImportOpen(false);
      setImportError("");
      setResults((current) => ({ ...current, [draft.id]: undefined }));
      toast.success("已导入请求");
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

  const getExpectation = () => {
    const status = Number(expectedStatus);
    if (!Number.isInteger(status) || status < 100 || status > 599) throw new Error("预期状态码应在 100 至 599 之间。");
    return status;
  };

  const persistCases = (next: SavedCase[]) => {
    try {
      localStorage.setItem(caseStorageKey, JSON.stringify(next));
      setCases(next);
      return true;
    } catch {
      toast.error("无法保存测试用例");
      return false;
    }
  };

  const openCaseDialog = () => {
    setCaseName(requestName(draft));
    setCaseGroup("positive");
    setCaseOpen(true);
  };

  const saveCase = () => {
    try {
      const name = caseName.trim();
      if (!name) throw new Error("请输入用例名称。");
      const next = {
        id: crypto.randomUUID(),
        name,
        group: caseGroup,
        draft: snapshotCaseDraft(draft, variables),
        expectedStatus: getExpectation(),
        expectedText,
      };
      if (persistCases([next, ...cases])) {
        setCaseOpen(false);
        toast.success("已保存测试用例");
      }
    } catch (error) {
      toast.error(message(error));
    }
  };

  const runSavedCases = async (entries: SavedCase[], runningAll: boolean) => {
    if (requestRunning.current || batch.current || !entries.length) return;
    const run = { stopped: false };
    batch.current = run;
    setBatchRunning(runningAll);
    if (runningAll) setSuiteProgress({ total: entries.length, results: [], stopping: false });
    const results: CaseResult[] = [];
    const date = new Date().toISOString();
    try {
      for (const entry of entries) {
        if (run.stopped) break;
        const outcome = await execute(entry.draft, entry.id);
        results.push(evaluateCase(entry, outcome));
        if (runningAll) setSuiteProgress({ total: entries.length, results: [...results], stopping: run.stopped });
      }
    } finally {
      batch.current = null;
      setBatchRunning(false);
      setSuiteProgress(undefined);
      const report = { id: crypto.randomUUID(), date, total: entries.length, results };
      const next = [report, ...reports].slice(0, 30);
      setReports(next);
      try {
        localStorage.setItem(reportStorageKey, JSON.stringify(next));
      } catch {
        toast.error("报告已生成，但无法保存到本机。");
      }
    }
  };

  const runCurrentCase = async () => {
    if (requestRunning.current || batch.current) return;
    try {
      const expectedStatus = getExpectation();
      setTestRun(null);
      const outcome = await execute(draft);
      setTestRun({ name: requestName(draft), expectedStatus, expectedText, outcome });
    } catch (error) {
      toast.error(message(error));
    }
  };

  return (
    <section ref={testingRoot} className="@container flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-panel" aria-label="测试工作台">
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 border-b border-border px-1 @min-[620px]:flex-nowrap @min-[620px]:px-2">
        <div className="min-w-0 [&>div]:border-b-0"><PanelTabs tabs={views} active={view} onChange={setView} /></div>
        {captureActive && (
          <button type="button" onClick={() => setView("inspect")} className="mr-2 flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] font-medium text-success hover:bg-success-soft">
            <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />记录中 · {captures.length}
          </button>
        )}
      </header>

      <div className={cn("flex min-h-0 flex-1 flex-col", view !== "request" && "hidden")}>
          <RequestStrip drafts={drafts} activeId={draft.id} loadingId={loadingId} onOpen={setActiveId} onClose={closeDraft} onAdd={() => addDraft()} />
          <form ref={requestForm} className="shrink-0 space-y-2 border-b border-border bg-panel px-3 py-2.5 @min-[800px]:px-4" onSubmit={(event) => void send(event)}>
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <input
                className="h-7 min-w-24 max-w-[28ch] flex-1 rounded-md border border-transparent bg-transparent px-1.5 text-[13px] font-semibold placeholder:text-muted-foreground hover:border-border focus:border-border"
                aria-label="请求名称"
                value={draft.name}
                onChange={(event) => updateDraft({ name: event.target.value })}
                placeholder="未命名请求"
              />
              <div className="ml-auto flex shrink-0 items-center gap-1">
                <Button variant="ghost" size="sm" onClick={openCaseDialog} disabled={!draft.url.trim()}><Save className="size-3.5" />保存用例</Button>
                <Button variant="ghost" size="icon-sm" onClick={() => setFocusResponse((value) => !value)} aria-pressed={focusResponse} aria-label={focusResponse ? "恢复请求与响应布局" : "专注响应"} title={focusResponse ? "恢复请求与响应布局" : "专注响应"}>
                  {focusResponse ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
                </Button>
              </div>
            </div>
            <div className="flex min-w-0 items-stretch gap-2">
              <div className="flex min-w-0 flex-1 items-stretch rounded-lg border border-border bg-panel focus-within:border-border-strong">
                <select
                  aria-label="HTTP 方法"
                  value={draft.method}
                  onChange={(event) => updateDraft({ method: event.target.value as HttpMethod })}
                  className={cn("w-[92px] shrink-0 self-stretch border-r border-border bg-transparent px-3 font-mono text-xs font-bold outline-none", draft.method === "GET" && "text-success")}
                >
                  {methods.map((method) => <option key={method} value={method}>{method}</option>)}
                </select>
                <input
                  ref={urlInput}
                  aria-label="请求 URL"
                  placeholder="输入请求 URL，或粘贴 cURL"
                  spellCheck={false}
                  className="h-9 min-w-0 flex-1 bg-transparent px-3 text-xs outline-none placeholder:text-muted-foreground"
                  value={draft.url}
                  onChange={(event) => updateDraft({ url: event.target.value })}
                  onPaste={paste}
                />
              </div>
              <Button type="submit" variant="default" className="h-9 px-3" aria-keyshortcuts="Control+Enter Meta+Enter" title="发送请求（Ctrl+Enter）" disabled={Boolean(loadingId) || batchRunning || !draft.url.trim()}>
                请求
              </Button>
              <Dropdown.Root>
                <Dropdown.Trigger asChild><Button className="h-9" aria-label="更多请求操作">更多</Button></Dropdown.Trigger>
                <Dropdown.Portal>
                  <Dropdown.Content align="end" sideOffset={5} className="z-40 min-w-40 rounded-lg border border-border bg-panel p-1 text-xs shadow-lg">
                    <Dropdown.Item className="flex cursor-pointer items-center gap-2 rounded px-2 py-2 outline-none focus:bg-muted" onSelect={() => { setImportValue(""); setImportError(""); setImportOpen(true); }}>
                      <Clipboard className="size-3.5" />导入 cURL
                    </Dropdown.Item>
                    <Dropdown.Item className="flex cursor-pointer items-center gap-2 rounded px-2 py-2 outline-none focus:bg-muted" onSelect={() => addDraft({ ...draft, id: crypto.randomUUID(), name: `${requestName(draft)} 副本` })}>
                      <Copy className="size-3.5" />复制到新标签
                    </Dropdown.Item>
                  </Dropdown.Content>
                </Dropdown.Portal>
              </Dropdown.Root>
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
        />
      </div>

      <div className={cn("flex min-h-0 flex-1 flex-col", (view !== "test" || assertionsOpen) && "hidden")}>
        <BenchmarkWorkspace onOpenAssertions={() => setAssertionsOpen(true)} />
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
              <CaseExpectation status={expectedStatus} text={expectedText} onStatus={setExpectedStatus} onText={setExpectedText} />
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
          variables={variables}
          runningId={loadingId}
          batchRunning={batchRunning}
          progress={suiteProgress}
          onAdd={() => draft.url.trim() ? openCaseDialog() : setView("request")}
          onOpen={(entry) => { addDraft({ ...entry.draft, id: crypto.randomUUID(), name: entry.name }); setView("request"); }}
          onRun={(entry) => void runSavedCases([entry], false)}
          onRunAll={() => void runSavedCases(cases, true)}
          onRunVisible={(entries) => void runSavedCases(entries, true)}
          onStop={() => {
            if (batch.current) batch.current.stopped = true;
            setSuiteProgress((current) => current && { ...current, stopping: true });
          }}
          onDelete={(id) => persistCases(cases.filter((entry) => entry.id !== id))}
          onVariablesChange={setVariables}
        />
      </div>

      <Modal open={importOpen} onOpenChange={setImportOpen} title="导入 cURL" className="max-w-lg" footer={<Button variant="default" disabled={!importValue.trim()} onClick={() => applyCurl(importValue)}>导入</Button>}>
        <Textarea aria-label="cURL 命令" value={importValue} onChange={(event) => setImportValue(event.target.value)} className="min-h-32 resize-y font-mono" placeholder={'curl "https://example.com"'} />
        {importError && <p className="mt-2 text-xs text-danger" role="alert">{importError}</p>}
      </Modal>
      <Modal open={caseOpen} onOpenChange={setCaseOpen} title="保存测试用例" description="用例保存在当前设备，授权字段会从用例中移除。" className="max-w-lg" footer={<Button variant="default" onClick={saveCase}>保存用例</Button>}>
        <label className="mb-4 grid gap-2 text-xs">用例名称<Input value={caseName} onChange={(event) => setCaseName(event.target.value)} /></label>
        <label className="mb-4 grid gap-2 text-xs">用例分组
          <Select value={caseGroup} onChange={(event) => setCaseGroup(event.target.value as CaseGroup)}>
            {caseGroups.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </Select>
        </label>
        <CaseExpectation status={expectedStatus} text={expectedText} onStatus={setExpectedStatus} onText={setExpectedText} />
      </Modal>
    </section>
  );
}

function CaseExpectation({ status, text, onStatus, onText }: {
  status: string;
  text: string;
  onStatus: (status: string) => void;
  onText: (value: string) => void;
}) {
  return (
    <div className="space-y-4">
      <label className="grid gap-2 text-xs">
        预期 HTTP 状态码
        <Input type="number" min={100} max={599} step={1} value={status} onChange={(event) => onStatus(event.target.value)} />
      </label>
      <label className="grid gap-2 text-xs">
        响应包含文本
        <Input value={text} onChange={(event) => onText(event.target.value)} placeholder="可选" />
      </label>
    </div>
  );
}

function TestRunPanel({ run }: { run: TestRun }) {
  const { outcome, expectedStatus, expectedText } = run;
  const response = outcome.response;
  if (!response) return <ResponsePanel error={outcome.error} />;
  const statusMatched = response.status === expectedStatus;
  const textMatched = !expectedText || response.body.includes(expectedText);
  return (
    <div className="min-h-0 min-w-0 overflow-auto p-4">
      <div className="mb-3 flex min-w-0 flex-wrap items-center gap-2">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{run.name}</h2>
        <ResponseStatus response={response} />
      </div>
      <div className="space-y-2 text-xs" aria-label="断言结果">
        <AssertionResult passed={statusMatched} description={`状态码应为 ${expectedStatus}`} />
        {expectedText && <AssertionResult passed={textMatched} partial={response.truncated && !textMatched} description={`响应包含「${expectedText}」`} />}
      </div>
    </div>
  );
}

function AssertionResult({ passed, partial, description }: { passed: boolean; partial?: boolean; description: string }) {
  const label = partial ? "内容截断" : passed ? "通过" : "失败";
  return <div className="flex items-center gap-2 rounded-lg border border-border px-3 py-2"><span className="min-w-0 flex-1 break-all">{description}</span><span className={partial ? "text-warning" : passed ? "text-success" : "text-danger"}>{label}</span></div>;
}
