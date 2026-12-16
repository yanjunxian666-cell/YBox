import { useEffect, useRef, useState, type FormEvent } from "react";
import { recentContext } from "./context";
import { useQueryClient } from "@tanstack/react-query";
import { runAgent, targetLabel, type AgentRun, type Target } from "./agent";
import { AlertTriangle, Copy, LoaderCircle, Send, Sparkles, SquarePen, X } from "lucide-react";
import { toast } from "sonner";
import { create } from "zustand";
import { Button } from "../ui/Button";
import { Textarea } from "../ui/Input";
import { cn } from "../../lib/utils";
import { isTauri } from "../../services/tauri";
import { useWorkspace } from "../../stores/workspace";
import { requiresAgentSqlConfirmation } from "../sql-workspace/sql-utils";
import { assistantApi, assistantError, providers, useAssistantConfig, type AssistantConfig, type ChatMessage } from "./assistant-api";

interface Conversation {
  scope: string;
  messages: ChatMessage[];
  pending: boolean;
  error?: string;
  setScope: (scope: string) => void;
  send: (config: AssistantConfig, text?: string, run?: AgentRun) => Promise<boolean>;
  editFailed: () => void;
  reset: () => void;
}

function conversationScope(config: AssistantConfig) {
  return JSON.stringify([config.provider, config.baseUrl, config.model]);
}

const useConversation = create<Conversation>((set, get) => ({
  scope: "",
  messages: [],
  pending: false,
  setScope(scope) {
    if (scope !== get().scope) set({ scope, messages: [], pending: false, error: undefined });
  },
  async send(config, text, run) {
    const { scope, pending, messages, error } = get();
    if (scope !== conversationScope(config) || pending || (!text && !error)) return false;
    const context: ChatMessage[] = text
      ? [...(error ? messages.slice(0, -1) : messages), { role: "user", content: text }]
      : messages;
    set({ messages: context, pending: true, error: undefined });
    try {
      const reply = run && text ? await runAgent(config, text, run) : await assistantApi.send(config, recentContext(context));
      if (get().messages === context) {
        set({
          messages: [...context, { role: "assistant", content: reply, trace: run?.trace.length ? [...run.trace] : undefined }],
          pending: false,
        });
      }
      return true;
    } catch (error) {
      if (get().messages === context) set({ pending: false, error: run?.signal.aborted ? "任务已停止，已执行的操作不会回滚" : assistantError(error) });
      return false;
    }
  },
  editFailed() {
    if (get().error) set({ messages: get().messages.slice(0, -1), error: undefined });
  },
  reset() {
    if (!get().pending) set({ messages: [], error: undefined });
  },
}));

export function AssistantPanel({ onConfigure, onClose, target }: { onConfigure: () => void; onClose?: () => void; target?: Target }) {
  const client = useQueryClient();
  const [enabled, setEnabled] = useState(false);
  const [trace, setTrace] = useState<string[]>([]);
  const [runId, setRunId] = useState(0);
  const [pendingSql, setPendingSql] = useState<string | null>(null);
  const sqlConfirm = useRef<{ resolve: (confirmed: boolean) => void } | null>(null);
  const controller = useRef<AbortController | null>(null);
  const targetKey = JSON.stringify(target);
  useEffect(() => {
    setEnabled(false);
    return () => controller.current?.abort();
  }, [targetKey]);
  const config = useAssistantConfig();
  const conversation = useConversation();
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const scrollTarget = useRef<HTMLDivElement>(null);
  const configured = config.data?.hasApiKey ? config.data : undefined;
  const scope = configured ? conversationScope(configured) : "";
  const currentConversation = conversation.scope === scope ? conversation : undefined;
  const { messages = [], pending, error } = currentConversation ?? {};
  const setScope = conversation.setScope;
  const loading = isTauri() && config.isPending;

  useEffect(() => {
    if (!loading) setScope(scope);
    setDraft("");
    setTrace([]);
    setEnabled(false);
    return () => controller.current?.abort();
  }, [scope, loading, setScope]);

  useEffect(() => {
    scrollTarget.current?.scrollIntoView({ block: "end" });
  }, [messages, pending, error, trace, pendingSql]);

  function settleSqlConfirm(confirmed: boolean) {
    const current = sqlConfirm.current;
    sqlConfirm.current = null;
    setPendingSql(null);
    current?.resolve(confirmed);
  }

  function confirmAgentSql(sql: string, signal: AbortSignal) {
    const preferences = useWorkspace.getState();
    const needed = requiresAgentSqlConfirmation(sql, target?.dialect, {
      query: preferences.confirmSqlQuery,
      insert: preferences.confirmSqlInsert,
      update: preferences.confirmSqlUpdate,
      delete: preferences.confirmSqlDelete,
    });
    if (!needed || signal.aborted) return Promise.resolve(!signal.aborted);
    return new Promise<boolean>((resolve) => {
      settleSqlConfirm(false);
      sqlConfirm.current = { resolve };
      setPendingSql(sql);
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!configured || !draft.trim() || pending) return;
    if (enabled) {
      const control = new AbortController();
      controller.current = control;
      control.signal.addEventListener("abort", () => settleSqlConfirm(false), { once: true });
      setEnabled(false);
      setRunId((id) => id + 1);
      const lines = [targetLabel(target)];
      setTrace(lines);
      void conversation.send(configured, draft.trim(), {
        target,
        signal: control.signal,
        trace: lines,
        confirmSql: (sql) => confirmAgentSql(sql, control.signal),
        log: line => {
          if (control.signal.aborted) return;
          lines.push(line);
          setTrace([...lines]);
        },
        refresh: () => {
          for (const key of ["tables", "tableMetadata", "table-data", "sqlHistory", "sql-history"]) {
            void client.invalidateQueries({ queryKey: [key] });
          }
        },
      }).then((done) => {
        // The finished run is rendered inside its reply, so drop the live copy.
        if (done) setTrace([]);
      }).finally(() => {
        if (controller.current === control) controller.current = null;
      });
    } else {
      setTrace([]);
      void conversation.send(configured, draft.trim());
    }
    setDraft("");
  }

  async function copyConversation() {
    try {
      await navigator.clipboard.writeText(messages.map((message) =>
        `${message.role === "user" ? "我" : "AI"}\n${message.content}`,
      ).join("\n\n"));
      toast.success("已复制对话");
    } catch (error) {
      toast.error("无法复制对话", { description: assistantError(error) });
    }
  }

  return (
    <section aria-label="AI 对话" className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-panel">
      <header className="flex h-11 shrink-0 items-center justify-between gap-1 border-b border-border px-3">
        <h2 className="min-w-0 truncate text-[13px] font-semibold">{messages.length ? "AI 对话" : "新对话"}</h2>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button variant="ghost" size="icon-sm" aria-label="复制对话" title="复制对话" disabled={!messages.length} onClick={() => void copyConversation()}>
            <Copy className="size-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="新建 AI 对话"
            title="新建 AI 对话"
            disabled={!messages.length || pending}
            onClick={() => { conversation.reset(); setDraft(""); setTrace([]); setEnabled(false); }}
          >
            <SquarePen className="size-3.5" />
          </Button>
          {onClose && (
            <Button variant="ghost" size="icon-sm" aria-label="关闭 AI 面板" title="关闭 AI 面板" onClick={onClose}>
              <X className="size-4" />
            </Button>
          )}
        </div>
      </header>

      <div className="relative min-h-0 flex-1 overflow-y-auto">
        {!messages.length ? (
          <div className="flex min-h-full items-center justify-center px-5 py-8 text-center">
            <div className="max-w-64">
              {loading ? (
                <p role="status" className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                  <LoaderCircle className="size-4 animate-spin" />读取 AI 配置…
                </p>
              ) : (
                <>
                  <Sparkles className="mx-auto size-9 text-muted-foreground/50" strokeWidth={1.5} aria-hidden />
                  <h3 className="mt-3 text-[13px] font-semibold">{configured ? "开始对话" : "还没有配置 AI"}</h3>
                  <p className="mt-2 text-xs leading-5 text-muted-foreground">
                    {configured
                      ? `${providers[configured.provider].label} · ${configured.model}`
                      : "在设置中选择服务商，填入模型和 API Key 后即可对话。"}
                  </p>
                  {!configured && <Button variant="default" size="sm" className="mt-3" onClick={onConfigure}>去配置</Button>}
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4 px-4 py-4" role="log" aria-label="对话消息">
            {messages.map((message, index) => (
              <div key={index} className={cn("flex", message.role === "user" && "justify-end")}>
                <div className={cn("max-w-[92%] min-w-0 rounded-xl px-3 py-2.5 text-[13px]", message.role === "user" ? "bg-muted" : "border border-border bg-panel-subtle")}>
                  <p className="mb-1 text-[11px] font-medium text-muted-foreground">{message.role === "user" ? "我" : "AI"}</p>
                  <div className="leading-6 break-words whitespace-pre-wrap">{message.content}</div>
                  {message.trace?.length ? (
                    <details className="mt-2 border-t border-border pt-2 text-[11px]">
                      <summary className="cursor-pointer text-muted-foreground">Agent 执行记录 · {message.trace.length} 条</summary>
                      <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all">{message.trace.join("\n")}</pre>
                    </details>
                  ) : null}
                </div>
              </div>
            ))}
            {trace.length > 0 && (
              <details key={runId} open className="rounded-lg border border-border p-2 text-xs">
                <summary className="cursor-pointer">Agent 执行记录</summary>
                <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all">{trace.join("\n")}</pre>
              </details>
            )}
            {pending && (
              <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
                <LoaderCircle className="size-3.5 animate-spin" /> {trace.length ? "Agent 处理中…" : "等待模型回复…"}
              </p>
            )}
            {error && (
              <div className="space-y-2">
                <p role="alert" className="text-xs leading-5 break-words text-danger">{error}</p>
                {configured && !trace.length && <Button variant="secondary" size="sm" onClick={() => void conversation.send(configured)}>重试</Button>}
                <Button variant="ghost" size="sm" onClick={() => {
                  const content = messages[messages.length - 1]?.content;
                  if (content === undefined) return;
                  setDraft(content);
                  conversation.editFailed();
                  requestAnimationFrame(() => {
                    input.current?.focus();
                    input.current?.setSelectionRange(content.length, content.length);
                  });
                }}>修改问题</Button>
              </div>
            )}
            <div ref={scrollTarget} />
          </div>
        )}
      </div>

      {configured && (
        <form onSubmit={submit} className="shrink-0 border-t border-border bg-panel p-3">
          <div className="mb-2 text-xs">
            {pending && trace.length ? (
              <Button type="button" size="sm" variant="secondary" onClick={() => controller.current?.abort()}>停止后续操作</Button>
            ) : (
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={enabled} disabled={pending} onChange={e => setEnabled(e.target.checked)} />
                本次启用 Agent
              </label>
            )}
            {enabled && <p className="mt-1 break-all leading-5 text-muted-foreground">
              {target?.dialect === "redis" ? <>{targetLabel(target)} · 仅允许 Redis 只读命令，命令、结果及本机诊断结果会发送给 {configured.model}。</> : !target ? <>未授权数据库访问，仅可进行本机诊断，结果会发送给 {configured.model}。</> : <>{targetLabel(target)} · 本次由 Agent 自动执行 SQL（可修改或删除数据），是否二次确认取决于「设置 → 数据库 → AI SQL 二次确认」。将向 {configured.model} 发送表结构、SQL、查询结果（每次最多 20 行）和本机诊断结果。</>}
            </p>}
          </div>
          <Textarea
            ref={input}
            value={draft}
            rows={3}
            maxLength={6_000}
            className="min-h-16 max-h-40 resize-y bg-panel-subtle text-[13px]"
            placeholder="输入消息"
            aria-label="给 AI 的消息"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <div className="mt-2 flex items-center justify-between gap-3">
            <span className="text-[10px] text-muted-foreground">消息会发送给所选 AI 服务</span>
            <Button type="submit" variant="default" size="sm" disabled={!draft.trim() || pending}>
              <Send className="size-3.5" />发送
            </Button>
          </div>
        </form>
      )}

      {pendingSql !== null && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-4" role="presentation">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="agent-sql-confirm-title"
            className="w-full max-w-xl overflow-hidden rounded-xl border border-border bg-panel shadow-2xl"
          >
            <div className="flex items-start gap-3 border-b border-border px-5 py-4">
              <div className="rounded-lg bg-warning-soft p-2 text-warning">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h2 id="agent-sql-confirm-title" className="text-sm font-semibold">确认执行 Agent SQL</h2>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">
                  Agent 请求执行以下 SQL，是否继续？只读连接仍会被后端拒绝，已执行的修改不会回滚。
                </p>
              </div>
            </div>
            <pre className="max-h-72 overflow-auto bg-background p-4 font-mono text-[11px] leading-5 text-foreground">{pendingSql}</pre>
            <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
              <Button type="button" variant="secondary" size="sm" onClick={() => settleSqlConfirm(false)}>取消</Button>
              <Button type="button" variant="default" size="sm" onClick={() => settleSqlConfirm(true)}>确认执行</Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
