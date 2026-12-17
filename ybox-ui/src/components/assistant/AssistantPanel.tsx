import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { recentContext } from "./context";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { runAgent, targetLabel, type AgentConfirmation, type AgentControl, type AgentRun, type Target } from "./agent";
import {
  AlertTriangle, ArrowUp, Bot, Box, Check, ChevronDown, Copy, Database, LoaderCircle, Pencil, RefreshCw, Search, Sparkles, SquarePen, X,
} from "lucide-react";
import { toast } from "sonner";
import { create } from "zustand";
import { Button } from "../ui/Button";
import { Textarea } from "../ui/Input";
import { cn } from "../../lib/utils";
import { isTauri } from "../../services/tauri";
import { useWorkspace } from "../../stores/workspace";
import { requiresAgentSqlConfirmation } from "../sql-workspace/sql-utils";
import {
  assistantApi, assistantConfigKey, assistantError, cleanAssistantConfig, modelLabel, providers,
  reasoningEffortLabels, useAssistantConfig, type AssistantConfig, type ChatMessage, type ReasoningEffort,
} from "./assistant-api";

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
  return JSON.stringify([config.provider, config.baseUrl]);
}

const reasoningOptions: { value: ReasoningEffort | "default"; label: string }[] = [
  { value: "default", label: reasoningEffortLabels.default },
  { value: "low", label: reasoningEffortLabels.low },
  { value: "medium", label: reasoningEffortLabels.medium },
  { value: "high", label: reasoningEffortLabels.high },
];
const preferredModels = ["deepseek-chat", "deepseek-reasoner", "deepseek-flash", "deepseek-v4-pro"];

function modelTone(id: string) {
  const lower = id.toLowerCase();
  if (lower.includes("deepseek")) return "bg-blue-500";
  if (lower.includes("qwen") || lower.includes("qwq")) return "bg-violet-500";
  if (lower.includes("gpt") || lower.includes("openai") || lower.startsWith("o1") || lower.startsWith("o3") || lower.startsWith("o4")) return "bg-emerald-500";
  if (lower.includes("claude")) return "bg-orange-500";
  if (lower.includes("glm")) return "bg-indigo-500";
  if (lower.includes("gemini")) return "bg-sky-500";
  return "bg-slate-500";
}

function ModelAvatar({ id, size = "md" }: { id: string; size?: "sm" | "md" }) {
  const letter = (modelLabel(id).match(/[A-Za-z0-9]/)?.[0] ?? "M").toUpperCase();
  return (
    <span
      className={cn(
        "grid shrink-0 place-items-center rounded-lg font-semibold text-white",
        size === "sm" ? "size-6 text-[10px]" : "size-8 text-xs",
        modelTone(id),
      )}
      aria-hidden="true"
    >
      {letter}
    </span>
  );
}

function renderInline(text: string) {
  const parts = text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/g);
  return parts.map((part, index) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return <code key={index} className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">{part.slice(1, -1)}</code>;
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={index}>{part.slice(2, -2)}</strong>;
    }
    return <span key={index}>{part}</span>;
  });
}

function CodeBlock({ code, language }: { code: string; language: string }) {
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-panel">
      <div className="flex items-center justify-between border-b border-border bg-panel-subtle px-2.5 py-1 text-[10px] text-muted-foreground">
        <span className="font-mono uppercase">{language || "code"}</span>
        <button
          type="button"
          onClick={() => void navigator.clipboard.writeText(code).then(
            () => toast.success("已复制代码"),
            () => toast.error("无法复制代码"),
          )}
          className="inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors hover:bg-muted hover:text-foreground"
        >
          <Copy className="size-3" />复制
        </button>
      </div>
      <pre className="max-h-64 overflow-auto p-2.5 font-mono text-[11px] leading-5"><code>{code}</code></pre>
    </div>
  );
}

function MessageContent({ content }: { content: string }) {
  const blocks = content.split(/(```[\s\S]*?```)/g);
  return (
    <div className="space-y-2 leading-6 break-words">
      {blocks.map((block, index) => {
        if (block.startsWith("```") && block.endsWith("```")) {
          const body = block.slice(3, -3);
          const newline = body.indexOf("\n");
          const language = newline >= 0 ? body.slice(0, newline).trim() : "";
          const code = newline >= 0 ? body.slice(newline + 1).replace(/\n$/, "") : body;
          return <CodeBlock key={index} code={code} language={language} />;
        }
        if (!block) return null;
        return <p key={index} className="whitespace-pre-wrap">{renderInline(block)}</p>;
      })}
    </div>
  );
}

function TraceLines({ lines }: { lines: string[] }) {
  return (
    <div className="mt-2 space-y-1 font-mono text-[10px] leading-4">
      {lines.map((line, index) => (
        <p
          key={index}
          className={cn(
            "whitespace-pre-wrap break-all rounded px-1.5 py-0.5",
            line.startsWith("错误：") ? "bg-danger-soft text-danger" : index === 0 ? "text-muted-foreground" : "bg-panel/70 text-muted-foreground",
          )}
        >
          {line}
        </p>
      ))}
    </div>
  );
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

export function AssistantPanel({ onConfigure, onClose, target, control }: {
  onConfigure: () => void;
  onClose?: () => void;
  target?: Target;
  control?: AgentControl;
}) {
  const client = useQueryClient();
  const [enabled, setEnabled] = useState(false);
  const [trace, setTrace] = useState<string[]>([]);
  const [runId, setRunId] = useState(0);
  const [pendingSql, setPendingSql] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<AgentConfirmation | null>(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ right: number; bottom: number } | null>(null);
  const [modelSearch, setModelSearch] = useState("");
  const [manualOpen, setManualOpen] = useState(false);
  const [manualModel, setManualModel] = useState("");
  const [savingConfig, setSavingConfig] = useState(false);
  const sqlConfirm = useRef<{ resolve: (confirmed: boolean) => void } | null>(null);
  const actionConfirm = useRef<{ resolve: (confirmed: boolean) => void } | null>(null);
  const controller = useRef<AbortController | null>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const config = useAssistantConfig();
  const conversation = useConversation();
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const scrollTarget = useRef<HTMLDivElement>(null);
  const configured = config.data?.hasApiKey ? config.data : undefined;
  const configuredConfig = configured ? cleanAssistantConfig(configured) : undefined;
  const scope = configured ? conversationScope(configured) : "";
  const currentConversation = conversation.scope === scope ? conversation : undefined;
  const { messages = [], pending, error } = currentConversation ?? {};
  const setScope = conversation.setScope;
  const loading = isTauri() && config.isPending;
  const modelsQuery = useQuery({
    queryKey: ["assistant-models", configured?.provider, configured?.baseUrl],
    queryFn: () => assistantApi.listModels(configuredConfig!),
    enabled: Boolean(configuredConfig) && isTauri(),
    retry: false,
    staleTime: 5 * 60_000,
  });

  useEffect(() => {
    if (!loading) setScope(scope);
    setDraft("");
    setTrace([]);
    setEnabled(false);
    setModelMenuOpen(false);
    setMenuPos(null);
    return () => controller.current?.abort();
  }, [scope, loading, setScope]);

  useEffect(() => {
    scrollTarget.current?.scrollIntoView({ block: "end" });
  }, [messages, pending, error, trace, pendingSql]);

  useEffect(() => {
    const node = input.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 160)}px`;
  }, [draft]);

  useEffect(() => {
    if (!modelMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const targetNode = event.target as Node;
      if (menuRef.current?.contains(targetNode) || modelButtonRef.current?.contains(targetNode)) return;
      setModelMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setModelMenuOpen(false);
    };
    const close = () => setModelMenuOpen(false);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", close);
    };
  }, [modelMenuOpen]);

  function toggleModelMenu() {
    if (pending || savingConfig || !configured) return;
    if (modelMenuOpen) {
      setModelMenuOpen(false);
      return;
    }
    const rect = modelButtonRef.current?.getBoundingClientRect();
    if (!rect) return;
    setMenuPos({ right: Math.max(8, window.innerWidth - rect.right), bottom: Math.max(8, window.innerHeight - rect.top + 8) });
    setModelSearch("");
    setManualOpen(false);
    setManualModel(configured.model);
    setModelMenuOpen(true);
    if (!modelsQuery.data && !modelsQuery.isFetching) void modelsQuery.refetch();
  }

  async function updateAssistantConfig(patch: Partial<AssistantConfig>) {
    if (!configured || !configuredConfig || savingConfig) return;
    setSavingConfig(true);
    try {
      const updated = await assistantApi.saveConfig(cleanAssistantConfig({ ...configuredConfig!, ...patch }));
      client.setQueryData(assistantConfigKey, updated);
      if (patch.model) setManualOpen(false);
    } catch (reason) {
      toast.error("更新模型失败", { description: assistantError(reason) });
    } finally {
      setSavingConfig(false);
    }
  }

  async function selectModel(model: string) {
    const next = model.trim();
    if (!next || next.length > 200 || savingConfig) return;
    if (next === configured?.model) return;
    await updateAssistantConfig({ model: next });
  }

  async function selectReasoning(value: ReasoningEffort | "default") {
    const current = configured?.reasoningEffort ?? "default";
    if (value === current || savingConfig) return;
    await updateAssistantConfig({ reasoningEffort: value === "default" ? undefined : value });
  }

  function settleSqlConfirm(confirmed: boolean) {
    const current = sqlConfirm.current;
    sqlConfirm.current = null;
    setPendingSql(null);
    current?.resolve(confirmed);
  }

  function settleActionConfirm(confirmed: boolean) {
    const current = actionConfirm.current;
    actionConfirm.current = null;
    setPendingAction(null);
    current?.resolve(confirmed);
  }

  function confirmAgentSql(sql: string, signal: AbortSignal) {
    const preferences = useWorkspace.getState();
    const dialect = control?.getTarget?.()?.dialect ?? target?.dialect;
    const needed = requiresAgentSqlConfirmation(sql, dialect, {
      query: preferences.confirmSqlQuery,
      insert: preferences.confirmSqlInsert,
      update: preferences.confirmSqlUpdate,
      delete: preferences.confirmSqlDelete,
    });
    if (!needed || signal.aborted) return Promise.resolve(!signal.aborted);
    return new Promise<boolean>((resolve) => {
      settleSqlConfirm(false);
      settleActionConfirm(false);
      sqlConfirm.current = { resolve };
      setPendingSql(sql);
    });
  }

  function confirmAgentAction(request: AgentConfirmation, signal: AbortSignal) {
    if (signal.aborted) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      settleSqlConfirm(false);
      settleActionConfirm(false);
      actionConfirm.current = { resolve };
      setPendingAction(request);
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!configured || !draft.trim() || pending) return;
    setModelMenuOpen(false);
    if (enabled) {
      const abort = new AbortController();
      controller.current = abort;
      abort.signal.addEventListener("abort", () => { settleSqlConfirm(false); settleActionConfirm(false); }, { once: true });
      setEnabled(false);
      setRunId((id) => id + 1);
      const lines = [targetLabel(target)];
      setTrace(lines);
      void conversation.send(configured, draft.trim(), {
        target,
        control,
        signal: abort.signal,
        trace: lines,
        confirmSql: (sql) => confirmAgentSql(sql, abort.signal),
        confirmAction: (request) => confirmAgentAction(request, abort.signal),
        log: line => {
          if (abort.signal.aborted) return;
          lines.push(line);
          setTrace([...lines]);
        },
        refresh: () => {
          for (const key of ["tables", "tableMetadata", "table-data", "sqlHistory", "sql-history", "connections", "sessions", "databases", "redis-status", "redis"]) {
            void client.invalidateQueries({ queryKey: [key] });
          }
        },
      }).then((done) => {
        // The finished run is rendered inside its reply, so drop the live copy.
        if (done) setTrace([]);
      }).finally(() => {
        if (controller.current === abort) controller.current = null;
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

  const modelTerm = modelSearch.trim().toLowerCase();
  const fetchedModels = modelsQuery.data ?? [];
  const allModels = Array.from(new Set([configured?.model, ...fetchedModels].filter((id): id is string => Boolean(id))));
  const modelOptions = allModels
    .filter((id) => !modelTerm || id.toLowerCase().includes(modelTerm) || modelLabel(id).toLowerCase().includes(modelTerm))
    .sort((left, right) => {
      const leftIndex = preferredModels.indexOf(left);
      const rightIndex = preferredModels.indexOf(right);
      if (leftIndex !== -1 || rightIndex !== -1) return (leftIndex === -1 ? 999 : leftIndex) - (rightIndex === -1 ? 999 : rightIndex);
      return left.localeCompare(right);
    });
  const suggestions = target?.dialect === "redis"
    ? ["查看当前 Redis 库有哪些键", "查看当前连接状态", "切换到工具箱并识别公网 IP"]
    : target
      ? ["查看当前数据库有哪些表", "查看当前连接状态", "切换到工具箱的测速页"]
      : ["把主题切换为暗色", "打开工具箱并识别公网 IP", "查看当前应用状态"];

  return (
    <section aria-label="AI 对话" className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-panel">
      <header className="flex h-11 shrink-0 items-center justify-between gap-1 border-b border-border px-3">
        <h2 className="flex min-w-0 items-center gap-1.5 truncate text-[13px] font-semibold">
          <Sparkles className="size-3.5 shrink-0 text-primary" />{messages.length ? "AI 对话" : "新对话"}
        </h2>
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
          <div className="flex min-h-full flex-col items-center justify-center px-5 py-8 text-center">
            <div className="w-full max-w-[320px]">
              {loading ? (
                <p role="status" className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                  <LoaderCircle className="size-4 animate-spin" />读取 AI 配置…
                </p>
              ) : configured ? (
                <>
                  <div className="mx-auto grid size-12 place-items-center rounded-2xl border border-border bg-panel-subtle text-primary">
                    <Sparkles className="size-5" />
                  </div>
                  <h3 className="mt-3 text-[14px] font-semibold">有什么可以帮你？</h3>
                  <p className="mt-1.5 text-[11px] leading-5 text-muted-foreground">{providers[configured.provider].label} · {configured.model}</p>
                  <div className="mt-4 flex flex-col gap-1.5">
                    {suggestions.map((suggestion) => (
                      <button
                        key={suggestion}
                        type="button"
                        onClick={() => {
                          setDraft(suggestion);
                          input.current?.focus();
                        }}
                        className="rounded-xl border border-border bg-panel px-3 py-2 text-left text-xs text-muted-foreground transition-colors hover:border-border-strong hover:bg-panel-subtle hover:text-foreground"
                      >
                        {suggestion}
                      </button>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <div className="mx-auto grid size-12 place-items-center rounded-2xl border border-border bg-panel-subtle text-muted-foreground">
                    <Sparkles className="size-5" />
                  </div>
                  <h3 className="mt-3 text-[14px] font-semibold">还没有配置 AI</h3>
                  <p className="mt-2 text-xs leading-5 text-muted-foreground">在设置中选择服务商，填入模型和 API Key 后即可对话。</p>
                  <Button variant="default" size="sm" className="mt-3" onClick={onConfigure}>去配置</Button>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-4 px-4 py-4" role="log" aria-label="对话消息">
            {messages.map((message, index) => (
              message.role === "user" ? (
                <div key={index} className="flex justify-end">
                  <div className="max-w-[90%] rounded-2xl rounded-br-md bg-muted px-3.5 py-2.5 text-[13px] leading-6 break-words whitespace-pre-wrap">
                    {message.content}
                  </div>
                </div>
              ) : (
                <div key={index} className="flex gap-2.5">
                  <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg border border-border bg-panel-subtle text-primary">
                    <Bot className="size-3.5" />
                  </span>
                  <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md border border-border bg-panel-subtle px-3.5 py-2.5 text-[13px]">
                    <MessageContent content={message.content} />
                    {message.trace?.length ? (
                      <details className="mt-2 border-t border-border pt-2 text-[11px]">
                        <summary className="cursor-pointer select-none text-muted-foreground">Agent 执行记录 · {message.trace.length} 条</summary>
                        <TraceLines lines={message.trace} />
                      </details>
                    ) : null}
                  </div>
                </div>
              )
            ))}
            {trace.length > 0 && (
              <div key={runId} className="rounded-xl border border-border bg-panel p-2 text-xs">
                <div className="flex items-center gap-1.5 px-1 pb-1 text-[11px] font-medium text-muted-foreground">
                  <Sparkles className="size-3.5 text-primary" />Agent 执行记录
                </div>
                <div className="max-h-48 overflow-auto"><TraceLines lines={trace} /></div>
              </div>
            )}
            {pending && (
              <p role="status" className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
                <LoaderCircle className="size-3.5 animate-spin" /> {trace.length ? "Agent 处理中…" : "等待模型回复…"}
              </p>
            )}
            {error && (
              <div className="rounded-xl border border-danger/20 bg-danger-soft px-3 py-2.5 text-xs">
                <p role="alert" className="flex items-start gap-2 leading-5 break-words text-danger">
                  <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />{error}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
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
              </div>
            )}
            <div ref={scrollTarget} />
          </div>
        )}
      </div>

      {configured && (
        <form onSubmit={submit} className="shrink-0 border-t border-border bg-panel p-3">
          <div className="rounded-2xl border border-border bg-panel p-2 shadow-xs transition-colors focus-within:border-border-strong">
            <div className="flex flex-wrap items-center gap-1.5 px-1.5 pt-1">
              {target ? (
                <>
                  <span className="inline-flex max-w-full items-center gap-1 rounded-md bg-muted/70 px-2 py-0.5 text-[11px] text-muted-foreground">
                    <Database className="size-3 shrink-0" /><span className="truncate">{target.name}</span>
                  </span>
                  <span className="inline-flex max-w-full items-center gap-1 rounded-md bg-muted/70 px-2 py-0.5 text-[11px] text-muted-foreground">
                    <Box className="size-3 shrink-0" /><span className="truncate">{target.database || "未选择库"}</span>
                  </span>
                </>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-md bg-muted/70 px-2 py-0.5 text-[11px] text-muted-foreground">
                  <Database className="size-3" />未连接数据库
                </span>
              )}
            </div>
            <Textarea
              ref={input}
              value={draft}
              rows={2}
              maxLength={6_000}
              className="min-h-12 max-h-40 resize-none border-0 bg-transparent px-1.5 py-1.5 text-[13px] shadow-none focus:ring-0"
              placeholder={enabled ? "输入你的问题，或描述要让 Agent 完成的操作" : "输入你的问题，我来帮你分析…"}
              aria-label="给 AI 的消息"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  event.currentTarget.form?.requestSubmit();
                }
              }}
            />
            <div className="mt-1 flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={pending}
                aria-pressed={enabled}
                title={enabled ? "当前为 Agent 自动执行模式，点击切换为普通对话" : "当前为普通对话，点击启用 Agent 自动执行"}
                onClick={() => setEnabled((value) => !value)}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-[11px] font-medium transition-colors disabled:opacity-50",
                  enabled ? "bg-primary-soft text-primary" : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <Sparkles className="size-3.5" />{enabled ? "Agent · 自动" : "对话"}
              </button>
              {pending && trace.length > 0 && (
                <Button type="button" size="sm" variant="secondary" className="h-7 px-2" onClick={() => controller.current?.abort()}>停止后续操作</Button>
              )}
              <div className="ml-auto flex items-center gap-1">
                <button
                  ref={modelButtonRef}
                  type="button"
                  disabled={pending || savingConfig}
                  onClick={toggleModelMenu}
                  aria-haspopup="menu"
                  aria-expanded={modelMenuOpen}
                  aria-label="选择模型"
                  className="inline-flex h-7 max-w-[180px] items-center gap-1.5 rounded-lg px-2 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                >
                  <Bot className="size-3.5 shrink-0 text-primary" />
                  <span className="truncate">{configured.model}</span>
                  <ChevronDown className="size-3 shrink-0" />
                </button>
                <button
                  type="submit"
                  disabled={!draft.trim() || pending}
                  aria-label="发送消息"
                  title="发送消息（Ctrl+Enter）"
                  className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-40"
                >
                  {pending ? <LoaderCircle className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
                </button>
              </div>
            </div>
          </div>
          {enabled && (
            <p className="mt-1.5 px-1 text-[10px] leading-4 text-muted-foreground">
              Agent 可切换页面、连接数据库、操作工作区、调用 SQL/Redis/HTTP/运维与工具箱能力；高风险操作会请求确认。结果会发送给 {configured.model}。
            </p>
          )}
        </form>
      )}

      {configured && modelMenuOpen && menuPos && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label="选择模型"
          style={{ position: "fixed", right: menuPos.right, bottom: menuPos.bottom, zIndex: 90 }}
          className="flex max-h-[460px] w-[520px] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-2xl border border-border bg-panel shadow-2xl"
        >
          <div className="shrink-0 p-2.5 pb-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                value={modelSearch}
                onChange={(event) => setModelSearch(event.target.value)}
                placeholder="搜索模型"
                aria-label="搜索模型"
                autoFocus
                className="h-9 w-full rounded-xl border border-border bg-panel pr-2 pl-8 text-xs outline-none transition-colors focus:border-primary/60"
              />
            </div>
          </div>
          <div className="flex min-h-0 flex-1 border-t border-border">
            <div className="flex min-h-0 w-[292px] shrink-0 flex-col border-r border-border">
              <div className="flex items-center justify-between px-3 py-2">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
                  <Bot className="size-3.5 text-primary" />{providers[configured.provider].label}
                </div>
                <button
                  type="button"
                  aria-label="刷新模型列表"
                  title="刷新模型列表"
                  disabled={modelsQuery.isFetching}
                  onClick={() => void modelsQuery.refetch()}
                  className="grid size-5 place-items-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
                >
                  <RefreshCw className={cn("size-3", modelsQuery.isFetching && "animate-spin")} />
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
                {modelsQuery.isFetching && !modelsQuery.data && (
                  <p role="status" className="flex items-center gap-1.5 px-2 py-2 text-[11px] text-muted-foreground">
                    <LoaderCircle className="size-3 animate-spin" />正在获取模型列表…
                  </p>
                )}
                {modelsQuery.isError && (
                  <div className="mx-1 mb-1 rounded-lg border border-danger/20 bg-danger-soft px-2.5 py-2 text-[11px] text-danger">
                    <p className="break-words">无法获取模型列表：{assistantError(modelsQuery.error)}</p>
                    <button type="button" onClick={() => void modelsQuery.refetch()} className="mt-1 font-medium underline">重试</button>
                  </div>
                )}
                {modelOptions.map((id) => (
                  <button
                    key={id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={id === configured.model}
                    disabled={savingConfig}
                    onClick={() => void selectModel(id)}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition-colors hover:bg-muted disabled:opacity-50",
                      id === configured.model && "bg-muted/80",
                    )}
                  >
                    <ModelAvatar id={id} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium">{modelLabel(id)}</span>
                      <span className="mt-0.5 block truncate font-mono text-[10px] text-muted-foreground">{id}</span>
                    </span>
                    {id === configured.model && <Check className="size-3.5 shrink-0 text-primary" />}
                  </button>
                ))}
                {!modelsQuery.isFetching && !modelsQuery.isError && modelOptions.length === 0 && (
                  <p className="px-2 py-2 text-[11px] text-muted-foreground">
                    {modelSearch.trim() ? "没有匹配的模型" : "未获取到模型，可手动输入模型 ID"}
                  </p>
                )}
                {manualOpen ? (
                  <div className="mt-1 flex items-center gap-1.5 px-1.5 py-1">
                    <input
                      value={manualModel}
                      onChange={(event) => setManualModel(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          void selectModel(manualModel);
                        }
                      }}
                      placeholder="输入模型 ID"
                      aria-label="手动输入模型 ID"
                      autoFocus
                      className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-panel px-2 font-mono text-xs outline-none focus:border-primary/60"
                    />
                    <Button type="button" size="sm" variant="default" disabled={!manualModel.trim() || savingConfig} onClick={() => void selectModel(manualModel)}>使用</Button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => { setManualOpen(true); setManualModel(configured.model); }}
                    className="mt-1 flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    <Pencil className="size-3.5" />手动输入模型 ID
                  </button>
                )}
              </div>
            </div>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto bg-panel-subtle/40 p-3">
              <div className="flex items-start gap-2.5">
                <ModelAvatar id={configured.model} />
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold">{modelLabel(configured.model)}</div>
                  <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">{configured.model}</div>
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between text-[11px] font-medium">
                  <span>思考强度</span>
                  <span className="font-normal text-muted-foreground">
                    {configured.reasoningEffort ? reasoningEffortLabels[configured.reasoningEffort] : reasoningEffortLabels.default}
                  </span>
                </div>
                <div role="group" aria-label="思考强度" className="mt-2 grid grid-cols-4 gap-0.5 rounded-lg bg-muted p-0.5">
                  {reasoningOptions.map((option) => {
                    const active = (configured.reasoningEffort ?? "default") === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        aria-pressed={active}
                        disabled={savingConfig}
                        onClick={() => void selectReasoning(option.value)}
                        className={cn(
                          "h-7 rounded-md text-[11px] transition-colors disabled:opacity-50",
                          active ? "bg-panel font-semibold text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                        )}
                      >
                        {option.value === "default" ? "默认" : option.label}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-2 text-[10px] leading-4 text-muted-foreground">仅在选择非默认强度时随请求发送 reasoning_effort，部分模型可能忽略该参数。</p>
              </div>
              <div className="rounded-lg border border-border bg-panel px-2.5 py-2 text-[10px] leading-4 text-muted-foreground">
                <div className="flex items-center justify-between gap-2">
                  <span>服务商</span>
                  <span className="truncate text-foreground">{providers[configured.provider].label}</span>
                </div>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <span>Base URL</span>
                  <span className="max-w-[120px] truncate font-mono" title={configured.baseUrl}>{configured.baseUrl.replace(/^https?:\/\//, "")}</span>
                </div>
              </div>
            </div>
          </div>
        </div>,
        document.body,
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
      {pendingAction && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 p-4" role="presentation">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="agent-action-confirm-title"
            className="w-full max-w-xl overflow-hidden rounded-xl border border-border bg-panel shadow-2xl"
          >
            <div className="flex items-start gap-3 border-b border-border px-5 py-4">
              <div className="rounded-lg bg-warning-soft p-2 text-warning">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h2 id="agent-action-confirm-title" className="text-sm font-semibold">{pendingAction.title}</h2>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">{pendingAction.message}</p>
              </div>
            </div>
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all bg-background p-4 font-mono text-[11px] leading-5 text-foreground">{pendingAction.detail}</pre>
            <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
              <Button type="button" variant="secondary" size="sm" onClick={() => settleActionConfirm(false)}>取消</Button>
              <Button type="button" variant="default" size="sm" onClick={() => settleActionConfirm(true)}>{pendingAction.confirmText ?? "确认执行"}</Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
