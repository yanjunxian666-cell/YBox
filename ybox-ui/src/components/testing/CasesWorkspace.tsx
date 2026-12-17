import { Copy, Download, Pencil, Play, Plus, Search, Square, Trash2 } from "lucide-react";
import { useRef, useState, type ChangeEvent } from "react";
import { toast } from "sonner";
import { cn, downloadFile } from "../../lib/utils";
import { Button } from "../ui/Button";
import { Input, Select } from "../ui/Input";
import { Modal } from "../ui/Modal";
import { AssertionEditor } from "./AssertionEditor";
import { cloneAssertions, validateAssertions, type Assertion } from "./assertions";
import { MethodLabel, PanelTabs } from "./RequestEditor";
import {
  caseAssertions, caseGroups, exportCases, parseCases, reportHtml, variableNamePattern,
  type CaseGroup, type CaseReport, type CaseResult, type Environment, type RunOptions, type SavedCase,
} from "./test-cases";

const tabs = [
  { id: "cases", label: "用例" },
  { id: "reports", label: "测试报告" },
  { id: "docs", label: "文档" },
] as const;
const categories = [{ id: "all", label: "全部" }, ...caseGroups] as const;

type VariableRow = { id: string; name: string; value: string };
const variableRow = (name = "", value = ""): VariableRow => ({ id: crypto.randomUUID(), name, value });

export function CasesWorkspace({
  cases, reports, variables, runningId, batchRunning, progress, runOptions, onAdd, onOpen, onRun, onRunAll, onRunVisible, onStop,
  onUpdate, onDelete, onDuplicate, onImport, onDeleteReport, onClearReports, onRunOptionsChange, onVariablesChange,
}: {
  cases: SavedCase[];
  reports: CaseReport[];
  variables: Environment;
  runningId: string | null;
  batchRunning: boolean;
  progress?: { total: number; results: CaseResult[]; stopping: boolean };
  runOptions: RunOptions;
  onAdd: () => void;
  onOpen: (entry: SavedCase) => void;
  onRun: (entry: SavedCase) => void;
  onRunAll: () => void;
  onRunVisible: (entries: SavedCase[]) => void;
  onStop: () => void;
  onUpdate: (entry: SavedCase) => void;
  onDelete: (id: string) => void;
  onDuplicate: (entry: SavedCase) => void;
  onImport: (entries: SavedCase[], skipped: number) => void;
  onDeleteReport: (id: string) => void;
  onClearReports: () => void;
  onRunOptionsChange: (options: RunOptions) => void;
  onVariablesChange: (variables: Environment) => void;
}) {
  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>("cases");
  const [group, setGroup] = useState<"all" | CaseGroup>("all");
  const [search, setSearch] = useState("");
  const [reportId, setReportId] = useState<string>();
  const [variablesOpen, setVariablesOpen] = useState(false);
  const [rows, setRows] = useState<VariableRow[]>([]);
  const [variableError, setVariableError] = useState("");
  const [editing, setEditing] = useState<SavedCase | null>(null);
  const [editName, setEditName] = useState("");
  const [editGroup, setEditGroup] = useState<CaseGroup>("positive");
  const [editAssertions, setEditAssertions] = useState<Assertion[]>([]);
  const [editError, setEditError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const searchValue = search.trim().toLowerCase();
  const visible = cases.filter((entry) =>
    (group === "all" || entry.group === group) &&
    (!searchValue || `${entry.name} ${entry.draft.method} ${entry.draft.url} ${groupLabel(entry.group)}`.toLowerCase().includes(searchValue)),
  );
  const report = reports.find(({ id }) => id === reportId) ?? reports[0];
  const filtered = group !== "all" || Boolean(searchValue);
  const latest = new Map<string, CaseResult>();
  for (const result of progress?.results ?? []) latest.set(result.id, result);
  for (const record of reports) {
    for (const result of record.results) {
      if (!latest.has(result.id)) latest.set(result.id, result);
    }
  }
  const passedTotal = report?.results.filter((entry) => entry.state === "passed").length ?? 0;
  const failedTotal = report?.results.filter((entry) => entry.state === "failed").length ?? 0;
  const incompleteTotal = report?.results.filter((entry) => entry.state === "incomplete").length ?? 0;
  const optionsLocked = batchRunning || Boolean(runningId);

  function openVariables() {
    setRows([...Object.entries(variables).map(([name, value]) => variableRow(name, value)), variableRow()]);
    setVariableError("");
    setVariablesOpen(true);
  }

  function saveVariables() {
    const defined = rows.map(({ name, value }) => [name.trim(), value] as const).filter(([name, value]) => name || value);
    if (defined.some(([name]) => !variableNamePattern.test(name))) {
      setVariableError("变量名请以字母或下划线开头，可包含字母、数字、下划线、点和连字符。");
      return;
    }
    if (new Set(defined.map(([name]) => name)).size !== defined.length) {
      setVariableError("变量名不能重复。");
      return;
    }
    onVariablesChange(Object.fromEntries(defined));
    setVariablesOpen(false);
  }

  function openEdit(entry: SavedCase) {
    setEditing(entry);
    setEditName(entry.name);
    setEditGroup(entry.group);
    setEditAssertions(cloneAssertions(caseAssertions(entry)));
    setEditError("");
  }

  function saveEdit() {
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
    const checked = cloneAssertions(editAssertions);
    const statusAssertion = checked.find((item) => item.type === "status");
    const textAssertion = checked.find((item) => item.type === "text");
    const durationAssertion = checked.find((item) => item.type === "duration");
    onUpdate({
      ...editing,
      name,
      group: editGroup,
      assertions: checked,
      expectedStatus: statusAssertion?.type === "status" ? Number(statusAssertion.min) : 200,
      expectedText: textAssertion?.type === "text" ? textAssertion.value : "",
      expectedDurationMs: durationAssertion?.type === "duration" ? Math.round(Number(durationAssertion.maxMs)) : undefined,
    });
    setEditing(null);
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
      downloadFile("ybox-test-report.json", JSON.stringify(report, null, 2), "application/json");
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="relative flex items-center border-b border-border">
        <div className="min-w-0 flex-1 [&>div]:border-b-0"><PanelTabs tabs={tabs} active={tab} onChange={setTab} /></div>
        <Button variant="ghost" size="sm" className="mx-2 shrink-0" onClick={openVariables}>环境变量 {Object.keys(variables).length} 项</Button>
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
              <label className="relative">
                <Search className="pointer-events-none absolute top-2 left-2.5 size-3.5 text-muted-foreground" />
                <Input className="h-7 w-36 pl-8" placeholder="搜索" aria-label="搜索测试用例" value={search} onChange={(event) => setSearch(event.target.value)} />
              </label>
              <input ref={fileInput} type="file" accept="application/json,.json" className="hidden" aria-hidden="true" onChange={(event) => void handleImportFile(event)} />
              <Button size="sm" variant="secondary" disabled={batchRunning} onClick={() => fileInput.current?.click()}>导入用例</Button>
              <Button size="sm" variant="secondary" disabled={!cases.length || batchRunning} onClick={exportAllCases}><Download className="size-3" />导出用例</Button>
              <Button size="sm" onClick={onAdd}>添加用例</Button>
              {batchRunning
                ? <Button size="sm" onClick={onStop} disabled={progress?.stopping}><Square className="size-3" />停止运行</Button>
                : <>
                    {filtered && <Button size="sm" onClick={() => onRunVisible(visible)} disabled={!visible.length || !!runningId}>运行筛选结果</Button>}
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
            <span className="text-muted-foreground">运行中点击「停止运行」会在当前请求完成后停止</span>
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
                  <th className="w-[178px] px-2 py-3 font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {visible.map((entry) => (
                  <tr key={entry.id} className="hover:bg-panel-subtle">
                    <td className="px-3 py-2.5">
                      <button type="button" onClick={() => onOpen(entry)} className="block max-w-full truncate rounded-sm text-left font-semibold hover:underline">{entry.name}</button>
                      <span className="mt-1 flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground"><MethodLabel method={entry.draft.method} /><span className="truncate" title={entry.draft.url}>{entry.draft.url}</span></span>
                    </td>
                    <td className="px-2 py-2.5">{groupLabel(entry.group)}</td>
                    <td className="px-2 py-2.5">{runningId === entry.id ? <span role="status" className="text-muted-foreground">运行中…</span> : <ResultBadge result={latest.get(entry.id)} />}</td>
                    <td className="px-2 py-2.5">
                      <div className="flex items-center gap-1">
                        <Button size="sm" disabled={!!runningId || batchRunning} onClick={() => onRun(entry)}><Play className="size-3" />运行</Button>
                        <Button size="icon-sm" variant="ghost" aria-label={`编辑 ${entry.name}`} title="编辑用例" disabled={batchRunning || runningId === entry.id} onClick={() => openEdit(entry)}><Pencil className="size-3.5" /></Button>
                        <Button size="icon-sm" variant="ghost" aria-label={`复制 ${entry.name}`} title="复制用例" disabled={batchRunning || runningId === entry.id} onClick={() => onDuplicate(entry)}><Copy className="size-3.5" /></Button>
                        <Button size="icon-sm" variant="danger-ghost" aria-label={`删除 ${entry.name}`} title="删除用例" disabled={batchRunning || runningId === entry.id} onClick={() => onDelete(entry.id)}><Trash2 className="size-3.5" /></Button>
                      </div>
                    </td>
                  </tr>
                ))}
                {!visible.length && (
                  <tr><td colSpan={4} className="px-4 py-8 text-center text-muted-foreground">{cases.length ? "没有匹配的用例" : "还没有测试用例，可以从当前 API 请求添加。"}</td></tr>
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
                <Button size="sm" variant="danger-ghost" onClick={() => onDeleteReport(report.id)}><Trash2 className="size-3" />删除报告</Button>
                <Button size="sm" variant="danger-ghost" onClick={onClearReports}><Trash2 className="size-3" />清空历史</Button>
              </div>
            </div>
            <div className="my-3 flex flex-wrap gap-3 rounded-lg border border-border bg-panel-subtle p-3 text-xs">
              <span>完成 {report.results.length}/{report.total}</span>
              <span className="text-success">通过 {passedTotal}</span>
              <span className="text-danger">失败 {failedTotal}</span>
              <span className="text-warning">内容截断 {incompleteTotal}</span>
              {report.results.length < report.total && <span className="text-muted-foreground">未执行 {report.total - report.results.length}</span>}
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
                      <span className="text-muted-foreground">{groupLabel(entry.group)}{entry.status != null && ` · HTTP ${entry.status}`}{entry.duration != null && ` · ${entry.duration} ms`}{entry.attempts && entry.attempts > 1 ? ` · 尝试 ${entry.attempts} 次` : ""}</span>
                      <ResultBadge result={entry} />
                    </div>
                    {entry.message && <p className="mt-1 break-all text-[11px] text-danger">{entry.message}</p>}
                    {assertions.length > 0 && (
                      <details className="mt-1 text-[11px] text-muted-foreground">
                        <summary className="cursor-pointer select-none">断言 {passedCount}/{assertions.length} 通过</summary>
                        <ul className="mt-1.5 space-y-1 pl-4">
                          {assertions.map((item) => (
                            <li key={item.id} className="flex items-start gap-2">
                              <span className={item.partial ? "text-warning" : item.passed ? "text-success" : "text-danger"}>{item.partial ? "截断" : item.passed ? "通过" : "失败"}</span>
                              <span className="min-w-0 break-all">{item.description}{item.actual ? ` · 实际：${item.actual}` : ""}</span>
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
          <p>在 API 请求中填写方法、地址和请求内容，再用「添加用例」保存。可按正向、负向、边界值、安全性和其他分组。</p>
          <p>在请求地址、参数、请求头、文本或表单中用 <code>{"{{baseUrl}}"}</code> 引用环境变量。变量值保留在本次应用会话，用例保存占位符。</p>
          <p>用例支持可组合的多条断言：状态码范围、响应头、JSON 路径、正则匹配、响应文本、响应时间和响应大小。列表中的「编辑」可修改名称、分组与断言，请求内容可通过「打开」载入 API 请求后重新保存。</p>
          <p>「导出用例」将全部用例保存为 JSON（已移除授权与凭据字段）；「导入用例」可读取该格式文件并跳过无效记录，单次最多保留 500 条用例。</p>
          <p>执行策略支持失败重试 0–3 次与失败后停止后续用例；运行中点击「停止运行」会在当前请求完成后停止。测试报告包含每条用例的断言明细与实际值，支持导出 JSON/HTML、删除单条报告或清空历史。</p>
        </div>
      )}
      <Modal open={Boolean(editing)} onOpenChange={(open) => { if (!open) setEditing(null); }} title="编辑测试用例" description="修改用例名称、分组与断言；请求内容可通过「打开」载入 API 请求后重新保存。" className="max-w-lg" footer={<Button variant="default" onClick={saveEdit}>保存修改</Button>}>
        <label className="mb-4 grid gap-2 text-xs">用例名称<Input value={editName} onChange={(event) => setEditName(event.target.value)} /></label>
        <label className="mb-4 grid gap-2 text-xs">用例分组
          <Select value={editGroup} onChange={(event) => setEditGroup(event.target.value as CaseGroup)}>
            {caseGroups.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
          </Select>
        </label>
        <AssertionEditor assertions={editAssertions} onChange={setEditAssertions} />
        {editError && <p className="mt-3 text-xs text-danger" role="alert">{editError}</p>}
      </Modal>
      <Modal open={variablesOpen} onOpenChange={setVariablesOpen} title="环境变量" description="在请求中使用 {{变量名}}。变量值仅在本次应用会话中保留。" className="max-w-lg" footer={<Button variant="default" onClick={saveVariables}>保存变量</Button>}>
        <div className="max-h-[45vh] space-y-2 overflow-auto p-1">
          {rows.map((row, index) => (
            <div key={row.id} className="grid grid-cols-[1fr_1.5fr_auto] gap-2">
              <Input value={row.name} aria-label={`变量名 ${index + 1}`} placeholder="变量名" onChange={(event) => setRows((current) => current.map((item) => item.id === row.id ? { ...item, name: event.target.value } : item))} />
              <Input value={row.value} type="password" aria-label={`变量值 ${index + 1}`} placeholder="值" onChange={(event) => setRows((current) => current.map((item) => item.id === row.id ? { ...item, value: event.target.value } : item))} />
              <Button variant="ghost" size="icon" aria-label={`移除变量 ${index + 1}`} onClick={() => setRows((current) => current.filter(({ id }) => id !== row.id))}><Trash2 className="size-3.5" /></Button>
            </div>
          ))}
        </div>
        <Button size="sm" className="mt-2" onClick={() => setRows((current) => [...current, variableRow()])}><Plus className="size-3.5" />添加变量</Button>
        {variableError && <p role="alert" className="mt-2 text-xs text-danger">{variableError}</p>}
      </Modal>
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
