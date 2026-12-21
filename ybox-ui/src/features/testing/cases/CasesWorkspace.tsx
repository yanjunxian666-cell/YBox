import { Copy, Download, ExternalLink, Pencil, Play, Plus, Search, Square, Trash2, X } from "lucide-react";
import { useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { cn, downloadFile } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { Input, Select, Textarea } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { AssertionEditor } from "@/features/testing/assertions/AssertionEditor";
import { ExtractionEditor } from "@/features/testing/assertions/ExtractionEditor";
import { cloneAssertions, validateAssertions, type Assertion } from "@/features/testing/assertions/assertions";
import { cloneExtractions, validateExtractions, type Extraction } from "@/features/testing/assertions/extractions";
import { parseDataRows, type DataRow } from "@/features/testing/request/data-driven";
import { activeVariables, exportEnvironments, parseEnvironments, type EnvironmentState } from "@/features/testing/request/environments";
import { mask, sensitive } from "@/features/testing/capture/capture-mask";
import { MethodLabel, PanelTabs } from "@/features/testing/request/RequestEditor";
import {
  caseAssertions, caseGroups, exportCases, parseCases, reportHtml, sanitizeReport, variableNamePattern,
  type CaseGroup, type CaseReport, type CaseResult, type RunOptions, type SavedCase,
} from "./test-cases";

const tabs = [
  { id: "cases", label: "用例" },
  { id: "reports", label: "测试报告" },
  { id: "docs", label: "文档" },
] as const;
const categories = [{ id: "all", label: "全部" }, ...caseGroups] as const;

type VariableRow = { id: string; name: string; value: string };
const variableRow = (name = "", value = ""): VariableRow => ({ id: crypto.randomUUID(), name, value });

function rowsFromVariables(variables: Record<string, string>): VariableRow[] {
  return [...Object.entries(variables).map(([name, value]) => variableRow(name, value)), variableRow()];
}

function rowsToVariables(rows: VariableRow[]): Record<string, string> {
  return Object.fromEntries(rows.map(({ name, value }) => [name.trim(), value] as const).filter(([name, value]) => name || value));
}

export function CasesWorkspace({
  cases, reports, environments, runningId, batchRunning, progress, runOptions, onAdd, onOpen, onRun, onRunAll, onRunVisible, onRunDataRows, onStop,
  onUpdate, onDelete, onDuplicate, onImport, onDeleteReport, onClearReports, onRunOptionsChange, onEnvironmentsChange,
}: {
  cases: SavedCase[];
  reports: CaseReport[];
  environments: EnvironmentState;
  runningId: string | null;
  batchRunning: boolean;
  progress?: { total: number; results: CaseResult[]; stopping: boolean };
  runOptions: RunOptions;
  onAdd: () => void;
  onOpen: (entry: SavedCase) => void;
  onRun: (entry: SavedCase) => void;
  onRunAll: () => void;
  onRunVisible: (entries: SavedCase[]) => void;
  onRunDataRows: (entries: SavedCase[], rows: DataRow[]) => void;
  onStop: () => void;
  onUpdate: (entry: SavedCase) => void | Promise<boolean>;
  onDelete: (id: string) => void;
  onDuplicate: (entry: SavedCase) => void;
  onImport: (entries: SavedCase[], skipped: number) => void;
  onDeleteReport: (id: string) => void;
  onClearReports: () => void;
  onRunOptionsChange: (options: RunOptions) => void;
  onEnvironmentsChange: (environments: EnvironmentState) => void | Promise<boolean>;
}) {
  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>("cases");
  const [group, setGroup] = useState<"all" | CaseGroup>("all");
  const [search, setSearch] = useState("");
  const [reportId, setReportId] = useState<string>();
  const [envDraft, setEnvDraft] = useState<EnvironmentState | null>(null);
  const [envRows, setEnvRows] = useState<VariableRow[]>([]);
  const [envError, setEnvError] = useState("");
  const envFileInput = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<SavedCase | null>(null);
  const [editName, setEditName] = useState("");
  const [editGroup, setEditGroup] = useState<CaseGroup>("positive");
  const [editAssertions, setEditAssertions] = useState<Assertion[]>([]);
  const [editExtractions, setEditExtractions] = useState<Extraction[]>([]);
  const [editError, setEditError] = useState("");
  const [dataOpen, setDataOpen] = useState(false);
  const [dataText, setDataText] = useState("");
  const [dataError, setDataError] = useState("");
  const [confirm, setConfirm] = useState<{ title: string; description: string; confirmText: string; action: () => void } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const searchValue = search.trim().toLowerCase();
  const visible = cases.filter((entry) =>
    (group === "all" || entry.group === group) &&
    (!searchValue || `${entry.name} ${entry.draft.method} ${entry.draft.url} ${groupLabel(entry.group)}`.toLowerCase().includes(searchValue)),
  );
  const report = reports.find(({ id }) => id === reportId) ?? reports[0];
  const filtered = group !== "all" || Boolean(searchValue);
  const latest = new Map<string, CaseResult>();
  for (const result of progress?.results ?? []) latest.set(result.caseId ?? result.id, result);
  for (const record of reports) {
    for (const result of record.results) {
      const key = result.caseId ?? result.id;
      if (!latest.has(key)) latest.set(key, result);
    }
  }
  const passedTotal = report?.results.filter((entry) => entry.state === "passed").length ?? 0;
  const failedTotal = report?.results.filter((entry) => entry.state === "failed").length ?? 0;
  const incompleteTotal = report?.results.filter((entry) => entry.state === "incomplete").length ?? 0;
  const optionsLocked = batchRunning || Boolean(runningId);
  const activeEnv = envDraft ? envDraft.environments.find((entry) => entry.id === envDraft.activeId) ?? envDraft.environments[0] : undefined;

  function syncRows(draft: EnvironmentState, rows: VariableRow[]): EnvironmentState {
    return {
      ...draft,
      environments: draft.environments.map((entry) => entry.id === draft.activeId ? { ...entry, variables: rowsToVariables(rows) } : entry),
    };
  }

  function openEnvironmentManager() {
    const draft: EnvironmentState = {
      activeId: environments.activeId,
      environments: environments.environments.map((entry) => ({ ...entry, variables: { ...entry.variables } })),
    };
    const active = draft.environments.find((entry) => entry.id === draft.activeId) ?? draft.environments[0];
    setEnvDraft({ ...draft, activeId: active.id });
    setEnvRows(rowsFromVariables(active.variables));
    setEnvError("");
  }

  function selectEnvironment(id: string) {
    if (!envDraft) return;
    const next = syncRows(envDraft, envRows);
    const target = next.environments.find((entry) => entry.id === id);
    if (!target) return;
    setEnvDraft({ ...next, activeId: id });
    setEnvRows(rowsFromVariables(target.variables));
    setEnvError("");
  }

  function addEnvironment() {
    if (!envDraft) return;
    if (envDraft.environments.length >= 20) {
      setEnvError("最多支持 20 个环境。");
      return;
    }
    const next = syncRows(envDraft, envRows);
    const existingNames = new Set(next.environments.map((entry) => entry.name));
    let index = next.environments.length + 1;
    let name = `环境 ${index}`;
    while (existingNames.has(name)) {
      index += 1;
      name = `环境 ${index}`;
    }
    const id = crypto.randomUUID();
    setEnvDraft({ activeId: id, environments: [...next.environments, { id, name, variables: {} }] });
    setEnvRows([variableRow()]);
    setEnvError("");
  }

  function renameActiveEnvironment(name: string) {
    if (!envDraft) return;
    setEnvDraft({
      ...envDraft,
      environments: envDraft.environments.map((entry) => entry.id === envDraft.activeId ? { ...entry, name } : entry),
    });
  }

  function deleteActiveEnvironment() {
    if (!envDraft) return;
    if (envDraft.environments.length <= 1) {
      setEnvError("至少需要保留一个环境。");
      return;
    }
    const remaining = envDraft.environments.filter((entry) => entry.id !== envDraft.activeId);
    const nextActive = remaining[0];
    setEnvDraft({ activeId: nextActive.id, environments: remaining });
    setEnvRows(rowsFromVariables(nextActive.variables));
    setEnvError("");
  }

  async function saveEnvironments() {
    if (!envDraft) return;
    const next = syncRows(envDraft, envRows);
    const names = next.environments.map((entry) => entry.name.trim());
    if (names.some((name) => !name)) {
      setEnvError("环境名称不能为空。");
      return;
    }
    if (names.some((name) => name.length > 80)) {
      setEnvError("环境名称不能超过 80 个字符。");
      return;
    }
    if (new Set(names).size !== names.length) {
      setEnvError("环境名称不能重复。");
      return;
    }
    for (const entry of next.environments) {
      if (Object.keys(entry.variables).length > 50) {
        setEnvError(`环境「${entry.name || "未命名"}」的变量不能超过 50 项。`);
        return;
      }
      for (const name of Object.keys(entry.variables)) {
        if (!variableNamePattern.test(name)) {
          setEnvError(`环境「${entry.name || "未命名"}」的变量名无效：${name}`);
          return;
        }
      }
    }
    const defined = envRows.map(({ name, value }) => [name.trim(), value] as const).filter(([name, value]) => name || value);
    if (defined.some(([name]) => !variableNamePattern.test(name))) {
      setEnvError("变量名请以字母或下划线开头，可包含字母、数字、下划线、点和连字符。");
      return;
    }
    if (new Set(defined.map(([name]) => name)).size !== defined.length) {
      setEnvError("变量名不能重复。");
      return;
    }
    const saved = await onEnvironmentsChange({
      activeId: next.activeId,
      environments: next.environments.map((entry) => ({ ...entry, name: entry.name.trim() })),
    });
    if (saved === false) return;
    setEnvDraft(null);
    toast.success("已保存环境变量");
  }

  function exportEnvironmentFile() {
    if (!envDraft) return;
    const next = syncRows(envDraft, envRows);
    downloadFile(`ybox-environments-${Date.now()}.json`, exportEnvironments(next), "application/json");
    toast.success(`已导出 ${next.environments.length} 个环境`);
  }

  async function importEnvironmentFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > 2_000_000) throw new Error("环境变量文件不能超过 2 MB。");
      const parsed = parseEnvironments(await file.text());
      const active = parsed.environments.find((entry) => entry.id === parsed.activeId) ?? parsed.environments[0];
      setEnvDraft(parsed);
      setEnvRows(rowsFromVariables(active.variables));
      setEnvError("");
      toast.success(`已导入 ${parsed.environments.length} 个环境，点击「保存环境」后生效`);
    } catch (error) {
      setEnvError(error instanceof Error ? error.message : String(error));
    }
  }

  function openEdit(entry: SavedCase) {
    setEditing(entry);
    setEditName(entry.name);
    setEditGroup(entry.group);
    setEditAssertions(cloneAssertions(caseAssertions(entry)));
    setEditExtractions(cloneExtractions(entry.extractions ?? []));
    setEditError("");
  }

  async function saveEdit() {
    if (!editing) return;
    const name = editName.trim();
    if (!name) {
      setEditError("请输入用例名称。");
      return;
    }
    const error = validateAssertions(editAssertions);
    if (error) {
      setEditError(error);
      return;
    }
    const extractionError = validateExtractions(editExtractions);
    if (extractionError) {
      setEditError(extractionError);
      return;
    }
    const checked = cloneAssertions(editAssertions);
    const checkedExtractions = cloneExtractions(editExtractions);
    const statusAssertion = checked.find((item) => item.type === "status");
    const textAssertion = checked.find((item) => item.type === "text");
    const durationAssertion = checked.find((item) => item.type === "duration");
    const saved = await onUpdate({
      ...editing,
      name,
      group: editGroup,
      assertions: checked,
      extractions: checkedExtractions.length ? checkedExtractions : undefined,
      expectedStatus: statusAssertion?.type === "status" ? Number(statusAssertion.min) : 200,
      expectedText: textAssertion?.type === "text" ? textAssertion.value : "",
      expectedDurationMs: durationAssertion?.type === "duration" ? Math.round(Number(durationAssertion.maxMs)) : undefined,
    });
    if (saved === false) return;
    setEditing(null);
  }

  function runDataDriven() {
    try {
      const rows = parseDataRows(dataText);
      if (visible.length * rows.length > 2000) throw new Error("数据驱动运行总次数不能超过 2000（用例数 × 数据行数）。");
      onRunDataRows(visible, rows);
      setDataOpen(false);
      setDataError("");
    } catch (error) {
      setDataError(error instanceof Error ? error.message : String(error));
    }
  }

  async function handleImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      if (file.size > 2_000_000) throw new Error("用例文件不能超过 2 MB。");
      const parsed = parseCases(await file.text());
      onImport(parsed.cases, parsed.skipped);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }

  function exportAllCases() {
    try {
      downloadFile(`ybox-test-cases-${Date.now()}.json`, exportCases(cases), "application/json");
      toast.success(`已导出 ${cases.length} 条用例`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    }
  }

  function exportReport(format: "json" | "html") {
    if (!report) return;
    if (format === "html") {
      downloadFile(`ybox-test-report-${report.id}.html`, reportHtml(report), "text/html;charset=utf-8");
    } else {
      downloadFile("ybox-test-report.json", JSON.stringify(sanitizeReport(report), null, 2), "application/json");
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="relative flex flex-wrap items-center border-b border-border">
        <div className="min-w-0 flex-1 [&>div]:border-b-0"><PanelTabs tabs={tabs} active={tab} onChange={setTab} /></div>
        <div className="flex shrink-0 items-center gap-1.5 pr-2">
          <label className="flex items-center gap-1 text-[11px] text-muted-foreground">
            当前环境
            <select
              aria-label="当前环境"
              value={environments.activeId}
              disabled={optionsLocked}
              onChange={(event) => onEnvironmentsChange({ ...environments, activeId: event.target.value })}
              className="h-7 max-w-32 rounded-lg border border-border bg-panel px-2 text-xs text-foreground disabled:opacity-50"
            >
              {environments.environments.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
            </select>
          </label>
          <Button variant="ghost" size="sm" disabled={optionsLocked} onClick={openEnvironmentManager}>环境变量 {Object.keys(activeVariables(environments)).length} 项</Button>
        </div>
      </div>
      {tab === "cases" && (
        <>
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-3 py-2.5">
            <div role="group" aria-label="用例分组" className="flex flex-wrap gap-1">
              {categories.map(({ id, label }) => {
                const total = id === "all" ? cases.length : cases.filter((entry) => entry.group === id).length;
                return (
                  <button type="button" aria-pressed={id === group} key={id} onClick={() => setGroup(id)} className={cn(
                    "rounded-full px-2.5 py-1 text-[11px] hover:bg-muted",
                    id === group ? "bg-muted font-semibold text-foreground" : "bg-panel-subtle text-muted-foreground",
                  )}>{label} ({total})</button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-muted-foreground" />
                <Input className="h-7 w-40 pr-7 pl-8" placeholder="搜索" aria-label="搜索测试用例" value={search} onChange={(event) => setSearch(event.target.value)} />
                {search && (
                  <button
                    type="button"
                    aria-label="清空搜索"
                    title="清空搜索"
                    onClick={() => setSearch("")}
                    className="absolute top-1/2 right-1.5 flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <X className="size-3" />
                  </button>
                )}
              </div>
              <input ref={fileInput} type="file" accept="application/json,.json" className="hidden" aria-hidden="true" onChange={(event) => void handleImportFile(event)} />
              <Button size="sm" variant="secondary" disabled={batchRunning} onClick={() => fileInput.current?.click()}>导入用例</Button>
              <Button size="sm" variant="secondary" disabled={!cases.length || batchRunning} onClick={exportAllCases}><Download className="size-3" />导出用例</Button>
              <Button size="sm" onClick={onAdd}>添加用例</Button>
              {batchRunning
                ? <Button size="sm" onClick={onStop} disabled={progress?.stopping}><Square className="size-3" />停止运行</Button>
                : <>
                    {filtered && <Button size="sm" onClick={() => onRunVisible(visible)} disabled={!visible.length || !!runningId}>运行筛选结果</Button>}
                    <Button size="sm" variant="secondary" disabled={!visible.length || !!runningId} onClick={() => { setDataText(""); setDataError(""); setDataOpen(true); }}>数据驱动</Button>
                    <Button size="sm" variant="default" onClick={onRunAll} disabled={!cases.length || !!runningId}>全部运行</Button>
                  </>}
            </div>
          </div>
          <div className="mx-3 mb-2 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-border bg-panel-subtle px-3 py-2 text-xs">
            <span className="font-medium">执行策略</span>
            <label className="flex items-center gap-1.5">失败重试
              <Select
                className="h-7 w-16"
                aria-label="失败重试次数"
                value={runOptions.retries}
                disabled={optionsLocked}
                onChange={(event) => onRunOptionsChange({ ...runOptions, retries: Number(event.target.value) })}
              >
                {[0, 1, 2, 3].map((count) => <option key={count} value={count}>{count} 次</option>)}
              </Select>
            </label>
            <label className="flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={runOptions.stopOnFailure}
                disabled={optionsLocked}
                onChange={(event) => onRunOptionsChange({ ...runOptions, stopOnFailure: event.target.checked })}
              />
              失败后停止后续用例
            </label>
            <span className="text-muted-foreground">运行中点击「停止运行」会在当前请求完成后停止；变量提取会写回当前环境</span>
          </div>
          {progress && (
            <div role="status" className="mx-3 mb-2 flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-border bg-panel-subtle px-3 py-2 text-xs">
              <span className="font-medium">{progress.stopping ? "当前请求完成后停止" : "正在运行用例"}</span>
              <span className="tabular-nums text-muted-foreground">已完成 {progress.results.length}/{progress.total}</span>
              <div aria-hidden="true" className="h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary transition-[width] duration-150" style={{ width: `${progress.results.length / progress.total * 100}%` }} />
              </div>
            </div>
          )}
          <div className="mx-3 mb-3 min-h-0 flex-1 overflow-auto rounded-lg border border-border">
            <table className="w-full table-fixed text-xs">
              <thead className="sticky top-0 z-10 bg-panel-subtle text-left text-muted-foreground">
                <tr className="border-b border-border">
                  <th className="px-3 py-3 font-medium">名称</th>
                  <th className="w-20 px-2 py-3 font-medium">分组</th>
                  <th className="w-24 px-2 py-3 font-medium">运行结果</th>
                  <th className="w-[210px] px-2 py-3 font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {visible.map((entry) => {
                  const assertionCount = caseAssertions(entry).filter((item) => item.enabled).length;
                  const extractionCount = (entry.extractions ?? []).filter((item) => item.enabled).length;
                  return (
                    <tr key={entry.id} className="hover:bg-panel-subtle">
                      <td className="px-3 py-2.5">
                        <button type="button" title="在 API 请求中打开" onClick={() => onOpen(entry)} className="block max-w-full truncate rounded-sm text-left font-semibold hover:underline">{entry.name}</button>
                        <span className="mt-1 flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground"><MethodLabel method={entry.draft.method} /><span className="truncate" title={entry.draft.url}>{entry.draft.url}</span></span>
                        <span className="mt-0.5 block text-[11px] text-muted-foreground">{assertionCount} 条断言{extractionCount ? ` · ${extractionCount} 项提取` : ""}</span>
                      </td>
                      <td className="px-2 py-2.5">{groupLabel(entry.group)}</td>
                      <td className="px-2 py-2.5">{runningId === entry.id ? <span role="status" className="text-muted-foreground">运行中…</span> : <ResultBadge result={latest.get(entry.id)} />}</td>
                      <td className="px-2 py-2.5">
                        <div className="flex items-center gap-1">
                          <Button size="sm" disabled={!!runningId || batchRunning} onClick={() => onRun(entry)}><Play className="size-3" />运行</Button>
                          <Button size="icon-sm" variant="ghost" aria-label={`编辑 ${entry.name}`} title="编辑用例" disabled={batchRunning || runningId === entry.id} onClick={() => openEdit(entry)}><Pencil className="size-3.5" /></Button>
                          <Button size="icon-sm" variant="ghost" aria-label={`打开 ${entry.name}`} title="在 API 请求中打开" disabled={batchRunning || runningId === entry.id} onClick={() => onOpen(entry)}><ExternalLink className="size-3.5" /></Button>
                          <Button size="icon-sm" variant="ghost" aria-label={`复制 ${entry.name}`} title="复制用例" disabled={batchRunning || runningId === entry.id} onClick={() => onDuplicate(entry)}><Copy className="size-3.5" /></Button>
                          <Button
                            size="icon-sm"
                            variant="danger-ghost"
                            aria-label={`删除 ${entry.name}`}
                            title="删除用例"
                            disabled={batchRunning || runningId === entry.id}
                            onClick={() => setConfirm({
                              title: "删除测试用例",
                              description: `确认删除用例「${entry.name}」？删除后无法恢复。`,
                              confirmText: "删除用例",
                              action: () => onDelete(entry.id),
                            })}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {!visible.length && (
                  <tr>
                    <td colSpan={4} className="px-4 py-10 text-center text-muted-foreground">
                      {cases.length ? (
                        <div className="flex flex-col items-center gap-2">
                          <span>没有匹配的用例</span>
                          <Button size="sm" variant="secondary" onClick={() => { setGroup("all"); setSearch(""); }}>清除筛选</Button>
                        </div>
                      ) : (
                        <div className="flex flex-col items-center gap-2">
                          <span>还没有测试用例，可以从当前 API 请求添加。</span>
                          <Button size="sm" onClick={onAdd}><Plus className="size-3" />添加当前请求为用例</Button>
                        </div>
                      )}
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
      {tab === "reports" && (
        <div className="min-h-0 flex-1 overflow-auto p-4">
          {report ? <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="flex items-center gap-2 text-xs">历史报告
                <select value={report.id} onChange={(event) => setReportId(event.target.value)} className="h-8 max-w-64 rounded-lg border border-border bg-panel px-2">
                  {reports.map((entry) => <option key={entry.id} value={entry.id}>{new Date(entry.date).toLocaleString("zh-CN")}</option>)}
                </select>
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button size="sm" onClick={() => exportReport("json")}><Download className="size-3" />导出 JSON</Button>
                <Button size="sm" onClick={() => exportReport("html")}><Download className="size-3" />导出 HTML</Button>
                <Button
                  size="sm"
                  variant="danger-ghost"
                  onClick={() => setConfirm({
                    title: "删除测试报告",
                    description: `确认删除 ${new Date(report.date).toLocaleString("zh-CN")} 的测试报告？`,
                    confirmText: "删除报告",
                    action: () => onDeleteReport(report.id),
                  })}
                >
                  <Trash2 className="size-3" />删除报告
                </Button>
                <Button
                  size="sm"
                  variant="danger-ghost"
                  onClick={() => setConfirm({
                    title: "清空测试报告",
                    description: `确认清空全部 ${reports.length} 份测试报告？此操作无法撤销。`,
                    confirmText: "清空历史",
                    action: onClearReports,
                  })}
                >
                  <Trash2 className="size-3" />清空历史
                </Button>
              </div>
            </div>
            <div className="my-3 flex flex-wrap gap-3 rounded-lg border border-border bg-panel-subtle p-3 text-xs">
              <span>完成 {report.results.length}/{report.total}</span>
              <span className="text-success">通过 {passedTotal}</span>
              <span className="text-danger">失败 {failedTotal}</span>
              <span className="text-warning">内容截断 {incompleteTotal}</span>
              {report.results.length < report.total && <span className="text-muted-foreground">未执行 {report.total - report.results.length}</span>}
              {report.dataRows && <span className="text-muted-foreground">数据行 {report.dataRows}</span>}
              {report.options && <span className="text-muted-foreground">重试 {report.options.retries} 次 · {report.options.stopOnFailure ? "失败后停止" : "失败后继续"}</span>}
            </div>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {report.results.map((entry) => {
                const assertions = entry.assertions ?? [];
                const passedCount = assertions.filter(({ passed }) => passed).length;
                return (
                  <li key={entry.id} className="px-3 py-2.5 text-xs">
                    <div className="flex flex-wrap items-center gap-3">
                      <span className="min-w-28 flex-1 break-words font-medium">{entry.name}</span>
                      <span className="text-muted-foreground">{groupLabel(entry.group)}{entry.status != null && ` · HTTP ${entry.status}`}{entry.duration != null && ` · ${entry.duration} ms`}{entry.attempts && entry.attempts > 1 ? ` · 尝试 ${entry.attempts} 次` : ""}{entry.dataRow !== undefined ? ` · 数据行 ${entry.dataRow}` : ""}</span>
                      <ResultBadge result={entry} />
                    </div>
                    {entry.data && (
                      <p className="mt-1 break-all text-[11px] text-muted-foreground">
                        {Object.entries(entry.data).map(([key, value]) => `${key}=${sensitive(key) ? mask : value}`).join(", ")}
                      </p>
                    )}
                    {entry.message && <p className="mt-1 break-all text-[11px] text-danger">{entry.message}</p>}
                    {entry.extractions?.length ? (
                      <ul className="mt-1.5 space-y-1 text-[11px]">
                        {entry.extractions.map((item) => (
                          <li key={item.id} className="flex items-start gap-2">
                            <span className={item.error ? "text-danger" : "text-success"}>{item.error ? "提取失败" : "已提取"}</span>
                            <span className="min-w-0 break-all">{item.variable}{item.error ? `：${item.error}` : ` = ${item.sensitive === true || sensitive(item.variable) ? mask : item.value ?? ""}`}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {assertions.length > 0 && (
                      <details className="mt-1 text-[11px] text-muted-foreground">
                        <summary className="cursor-pointer select-none">断言 {passedCount}/{assertions.length} 通过</summary>
                        <ul className="mt-1.5 space-y-1 pl-4">
                          {assertions.map((item) => (
                            <li key={item.id} className="flex items-start gap-2">
                              <span className={item.partial ? "text-warning" : item.passed ? "text-success" : "text-danger"}>{item.partial ? "截断" : item.passed ? "通过" : "失败"}</span>
                              <span className="min-w-0 break-all">{item.description}{item.actual ? ` · 实际：${item.sensitive || sensitive(item.description) ? mask : item.actual}` : ""}</span>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </li>
                );
              })}
            </ul>
          </> : <p className="py-9 text-center text-xs text-muted-foreground">运行用例后可在此查看并导出测试报告。</p>}
        </div>
      )}
      {tab === "docs" && (
        <div className="min-h-0 flex-1 space-y-3 overflow-auto p-4 text-xs leading-6 text-muted-foreground">
          <h2 className="text-sm font-semibold text-foreground">用例操作</h2>
          <p>在 API 请求中填写方法、地址和请求内容，再用「添加用例」保存。保存窗口会展示即将保存的请求方法和地址，并可在保存前配置断言与变量提取。可按正向、负向、边界值、安全性和其他分组。</p>
          <p>在请求地址、参数、请求头、文本或表单中用 <code>{"{{baseUrl}}"}</code> 引用环境变量。顶部可切换当前环境；「环境变量」中可新建、重命名、删除环境并导入/导出 JSON 环境文件，环境与变量会保存到本机数据库。</p>
          <p>用例支持可组合的多条断言：状态码范围、响应头、JSON 路径、正则匹配、响应文本、响应时间和响应大小。列表会显示每条用例启用的断言与提取数量；「编辑」可修改名称、分组、断言与后置变量提取，「打开」或在编辑窗口点击「打开请求」可将请求内容载入 API 请求页后重新保存。删除用例、删除报告和清空历史前都会弹出确认框。</p>
          <p>后置变量提取支持 JSON 路径、正则第 1 个捕获组与响应头，提取结果写入变量供后续用例引用；顺序运行时会写回当前环境，数据驱动运行仅在当前数据行内生效。</p>
          <p>「数据驱动」支持粘贴 CSV（首行变量名）或 JSON 对象数组，每行数据依次运行当前筛选结果；报告中会标注数据行并对敏感变量值脱敏显示。</p>
          <p>「导出用例」将全部用例保存为 JSON（已移除授权与凭据字段）；「导入用例」可读取该格式文件并跳过无效记录，单次最多保留 500 条用例。</p>
          <p>执行策略支持失败重试 0–3 次与失败后停止后续用例；运行中点击「停止运行」会在当前请求完成后停止。测试报告包含每条用例的断言明细、提取结果与实际值，支持导出 JSON/HTML、删除单条报告或清空历史。</p>
        </div>
      )}
      <Modal
        open={Boolean(editing)}
        onOpenChange={(open) => { if (!open) setEditing(null); }}
        title="编辑测试用例"
        description="修改用例名称、分组、断言与变量提取；需要修改请求内容时可点击「打开请求」载入 API 请求页后重新保存。"
        className="max-w-xl"
        footer={
          <>
            <Button
              variant="ghost"
              className="mr-auto"
              onClick={() => {
                if (!editing) return;
                const entry = editing;
                setEditing(null);
                onOpen(entry);
              }}
            >
              <ExternalLink className="size-3.5" />打开请求
            </Button>
            <Button variant="ghost" onClick={() => setEditing(null)}>取消</Button>
            <Button variant="default" onClick={saveEdit}>保存修改</Button>
          </>
        }
      >
        <label className="mb-4 grid gap-2 text-xs">用例名称<Input value={editName} onChange={(event) => setEditName(event.target.value)} /></label>
        <label className="mb-4 grid gap-2 text-xs">用例分组
          <Select value={editGroup} onChange={(event) => setEditGroup(event.target.value as CaseGroup)}>
            {caseGroups.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </Select>
        </label>
        <div className="mb-4">
          <h3 className="mb-2 text-xs font-semibold">断言</h3>
          <AssertionEditor assertions={editAssertions} onChange={setEditAssertions} />
        </div>
        <div>
          <h3 className="mb-2 text-xs font-semibold">后置变量提取（可选）</h3>
          <ExtractionEditor extractions={editExtractions} onChange={setEditExtractions} />
        </div>
        {editError && <p className="mt-3 text-xs text-danger" role="alert">{editError}</p>}
      </Modal>
      <Modal
        open={Boolean(envDraft)}
        onOpenChange={(open) => { if (!open) setEnvDraft(null); }}
        title="环境变量"
        description="管理多套环境及其变量；请求中使用 {{变量名}} 引用当前环境。导出的环境文件包含变量明文，请妥善保管。"
        className="max-w-2xl"
        footer={<Button variant="default" onClick={saveEnvironments}>保存环境</Button>}
      >
        {envDraft && activeEnv && (
          <>
            <div className="mb-3 flex flex-wrap items-center gap-1.5">
              {envDraft.environments.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={entry.id === envDraft.activeId}
                  onClick={() => selectEnvironment(entry.id)}
                  className={cn(
                    "rounded-full px-2.5 py-1 text-[11px] hover:bg-muted",
                    entry.id === envDraft.activeId ? "bg-muted font-semibold text-foreground" : "bg-panel-subtle text-muted-foreground",
                  )}
                >
                  {entry.name || "未命名"}
                </button>
              ))}
              <Button size="sm" variant="secondary" onClick={addEnvironment}><Plus className="size-3" />新建环境</Button>
              <Button size="sm" variant="danger-ghost" disabled={envDraft.environments.length <= 1} onClick={deleteActiveEnvironment}><Trash2 className="size-3" />删除环境</Button>
            </div>
            <label className="mb-3 grid gap-1.5 text-xs">环境名称
              <Input aria-label="环境名称" value={activeEnv.name} onChange={(event) => renameActiveEnvironment(event.target.value)} />
            </label>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium">变量</span>
              <div className="flex items-center gap-1.5">
                <input ref={envFileInput} type="file" accept="application/json,.json" className="hidden" aria-hidden="true" onChange={(event) => void importEnvironmentFile(event)} />
                <Button size="sm" variant="secondary" onClick={() => envFileInput.current?.click()}>导入环境</Button>
                <Button size="sm" variant="secondary" onClick={exportEnvironmentFile}><Download className="size-3" />导出环境</Button>
              </div>
            </div>
            <div className="max-h-[40vh] space-y-2 overflow-auto p-1">
              {envRows.map((row, index) => (
                <div key={row.id} className="grid grid-cols-[1fr_1.5fr_auto] gap-2">
                  <Input value={row.name} aria-label={`变量名 ${index + 1}`} placeholder="变量名" onChange={(event) => setEnvRows((current) => current.map((item) => item.id === row.id ? { ...item, name: event.target.value } : item))} />
                  <Input value={row.value} type="password" aria-label={`变量值 ${index + 1}`} placeholder="值" onChange={(event) => setEnvRows((current) => current.map((item) => item.id === row.id ? { ...item, value: event.target.value } : item))} />
                  <Button variant="ghost" size="icon" aria-label={`移除变量 ${index + 1}`} onClick={() => setEnvRows((current) => current.filter(({ id }) => id !== row.id))}><Trash2 className="size-3.5" /></Button>
                </div>
              ))}
            </div>
            <Button size="sm" className="mt-2" onClick={() => setEnvRows((current) => [...current, variableRow()])}><Plus className="size-3.5" />添加变量</Button>
            {envError && <p role="alert" className="mt-2 text-xs text-danger">{envError}</p>}
          </>
        )}
      </Modal>
      <Modal
        open={dataOpen}
        onOpenChange={setDataOpen}
        title="数据驱动运行"
        description="使用 CSV（首行变量名）或 JSON 对象数组为每条用例提供参数；每行数据依次运行当前筛选结果，可在请求中用 {{变量名}} 引用。"
        className="max-w-xl"
        footer={<Button variant="default" disabled={!dataText.trim() || optionsLocked} onClick={runDataDriven}>运行数据驱动</Button>}
      >
        <Textarea
          aria-label="数据行"
          className="min-h-44 resize-y font-mono"
          placeholder={'username,password\nalice,secret1\nbob,secret2\n\n或 JSON：\n[{"username":"alice","password":"secret1"}]'}
          value={dataText}
          onChange={(event) => setDataText(event.target.value)}
        />
        {dataError && <p className="mt-2 text-xs text-danger" role="alert">{dataError}</p>}
      </Modal>
      <ConfirmDialog
        open={Boolean(confirm)}
        onOpenChange={(open) => { if (!open) setConfirm(null); }}
        title={confirm?.title ?? ""}
        description={confirm?.description ?? ""}
        confirmText={confirm?.confirmText}
        onConfirm={() => {
          const current = confirm;
          setConfirm(null);
          current?.action();
        }}
      />
    </div>
  );
}

function groupLabel(group: CaseGroup) {
  return caseGroups.find(({ id }) => id === group)?.label ?? "其他";
}

function ResultBadge({ result }: { result?: CaseResult }) {
  if (!result) return <span className="text-muted-foreground">未运行</span>;
  const { className, label } = {
    passed: { className: "bg-success-soft text-success", label: "通过" },
    failed: { className: "bg-danger-soft text-danger", label: "失败" },
    incomplete: { className: "bg-warning-soft text-warning", label: "内容截断" },
  }[result.state];
  return <span className={cn("inline-flex whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px]", className)} title={result.message}>{label}</span>;
}
