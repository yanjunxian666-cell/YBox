import { ArrowLeft, ChevronRight, FlaskConical, Save } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { BenchmarkWorkspace } from "@/features/testing/benchmark/BenchmarkWorkspace";
import { AssertionEditor } from "@/features/testing/assertions/AssertionEditor";
import { EmptyPanel, MethodLabel, ResponsePanel, ResponseStatus } from "@/features/testing/request/RequestEditor";
import { evaluateAssertions, type Assertion } from "@/features/testing/assertions/assertions";
import type { Environment, Outcome } from "@/features/testing/cases/test-cases";
import type { RequestDraft } from "@/features/testing/request/http-client";
import type { TestingView } from "@/pages/TestingPage";
import { mask } from "@/features/testing/capture/capture-mask";

interface TestRun {
  name: string;
  assertions: Assertion[];
  outcome: Outcome;
}

export function TestWorkbench({
  view,
  assertionsOpen,
  draft,
  variables,
  assertions,
  loadingId,
  batchRunning,
  testRun,
  onOpenAssertions,
  onCloseAssertions,
  onAssertionsChange,
  onRun,
  onSave,
  onEditRequest,
}: {
  view: TestingView;
  assertionsOpen: boolean;
  draft: RequestDraft;
  variables: Environment;
  assertions: Assertion[];
  loadingId: string | null;
  batchRunning: boolean;
  testRun: TestRun | null;
  onOpenAssertions: () => void;
  onCloseAssertions: () => void;
  onAssertionsChange: (assertions: Assertion[]) => void;
  onRun: () => void;
  onSave: () => void;
  onEditRequest: () => void;
}) {
  return (
    <>
      <div className={cn("flex min-h-0 flex-1 flex-col", (view !== "test" || assertionsOpen) && "hidden")}>
        <BenchmarkWorkspace onOpenAssertions={onOpenAssertions} draft={draft} variables={variables} />
      </div>
      {view === "test" && assertionsOpen && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-2">
            <Button variant="ghost" size="sm" onClick={onCloseAssertions}><ArrowLeft className="size-3.5" />返回压测台</Button>
            <h2 className="text-xs font-semibold">请求断言</h2>
          </div>
          <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] @min-[655px]:grid-cols-[minmax(250px,1fr)_minmax(0,1.25fr)] @min-[655px]:grid-rows-1">
            <div className="min-w-0 overflow-auto border-b border-border p-4 @min-[655px]:border-r @min-[655px]:border-b-0">
              <div className="mb-4 flex items-center gap-2 rounded-lg border border-border bg-panel-subtle px-3 py-2.5 text-xs">
                <MethodLabel method={draft.method} /><span className="min-w-0 flex-1 truncate">{draft.url || "尚未设置请求地址"}</span>
                <Button variant="ghost" size="icon-sm" title="编辑请求" aria-label="编辑请求" onClick={onEditRequest}><ChevronRight className="size-4" /></Button>
              </div>
              <AssertionEditor assertions={assertions} onChange={onAssertionsChange} />
              <div className="mt-5 flex flex-wrap gap-2">
                <Button variant="default" onClick={onRun} disabled={!draft.url.trim() || Boolean(loadingId) || batchRunning}><FlaskConical className="size-3.5" />运行测试</Button>
                <Button onClick={onSave} disabled={!draft.url.trim()}><Save className="size-3.5" />保存用例</Button>
              </div>
            </div>
            {loadingId && !batchRunning ? <EmptyPanel>正在运行测试…</EmptyPanel> : testRun ? <TestRunPanel run={testRun} /> : <EmptyPanel>运行测试后在此查看断言结果</EmptyPanel>}
          </div>
        </div>
      )}
    </>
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
