import { memo, useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { recentAgentHistory, recentContext } from "./context";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { runAgent, targetLabel, type AgentConfirmation, type AgentControl, type AgentRun, type Target } from "./agent";
import {
  AlertTriangle, ArrowDown, ArrowUp, Bot, Box, Brain, Check, ChevronDown, Copy, Database, LoaderCircle, Mic, Pencil, RefreshCw, Search, Sparkles, SquarePen, X,
} from "lucide-react";
import { toast } from "sonner";
import { create } from "zustand";
import { Button } from "@/components/ui/Button";
import { Textarea } from "@/components/ui/Input";
import { cn, errorMessage } from "@/lib/utils";
import { isTauri } from "@/services/tauri";
import { readAppSection, writeAppSection } from "@/services/app-storage";
import { useWorkspace } from "@/stores/workspace";
import { requiresAgentSqlConfirmation } from "@/features/sql-workspace/sql-utils";
import { VoiceInputButton, formatVoiceClock, type VoiceInputControls, type VoiceInputState } from "./VoiceInputButton";
import {
  assistantApi, assistantConfigKey, assistantError, cleanAssistantConfig, modelLabel, providers,
  reasoningEffortLabels, useAssistantConfig, type AssistantConfig, type ChatMessage, type ReasoningEffort,
} from "./assistant-api";

interface ConversationOptions {
  requestId?: string;
  signal?: AbortSignal;
}

interface Conversation {
  scope: string;
  messages: ChatMessage[];
  pending: boolean;
  streaming?: string;
  streamingReasoning?: string;
  error?: string;
  stopped?: boolean;
  setScope: (scope: string) => void;
  send: (config: AssistantConfig, text?: string, run?: AgentRun, options?: ConversationOptions) => Promise<boolean>;
  edit: (config: AssistantConfig, index: number, text: string, run?: AgentRun, options?: ConversationOptions) => Promise<boolean>;
  regenerate: (config: AssistantConfig, options?: ConversationOptions) => Promise<boolean>;
  editFailed: () => void;
  reset: () => void;
}

function conversationScope(config: AssistantConfig) {
  return JSON.stringify([config.provider, config.baseUrl]);
}

function readAgentMode() {
  const value = readAppSection<unknown>("agent_mode", 0);
  return value === 1 || value === true;
}

function writeAgentMode(enabled: boolean) {
  void writeAppSection("agent_mode", enabled ? 1 : 0);
}

const reasoningOptions: { value: ReasoningEffort | "default"; label: string }[] = [
  { value: "default", label: reasoningEffortLabels.default },
  { value: "low", label: reasoningEffortLabels.low },
  { value: "medium", label: reasoningEffortLabels.medium },
  { value: "high", label: reasoningEffortLabels.high },
];
const preferredModels = ["deepseek-chat", "deepseek-reasoner", "deepseek-flash", "deepseek-v4-pro"];

function needsTranscriptSpace(before: string, next: string) {
  if (!before || !next) return false;
  if (/^[，。；：、,.!?！？;:）)】\]]/.test(next)) return false;
  if (/[，。；：、,.!?！？;:（(【\[]$/.test(before)) return false;
  return /[A-Za-z0-9]$/.test(before) && /^[A-Za-z0-9]/.test(next);
}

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
        size === "sm" ? "size-6 text-micro" : "size-8 text-xs",
        modelTone(id),
      )}
      aria-hidden="true"
    >
      {letter}
    </span>
  );
}

async function copyText(text: string, successMessage: string) {
  try {
    if (!navigator.clipboard) throw new Error("当前环境不支持剪贴板。");
    await navigator.clipboard.writeText(text);
    toast.success(successMessage);
  } catch (error) {
    toast.error("复制失败", { description: errorMessage(error) });
  }
}

const inlinePattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|~~[^~\n]+~~|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\s]+\))/g;

function InlineText({ text }: { text: string }) {
  const parts = text.split(inlinePattern);
  return (
    <>
      {parts.map((part, index) => {
        if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
          return <code key={index} className="rounded bg-muted px-1 py-0.5 font-mono text-caption">{part.slice(1, -1)}</code>;
        }
        if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
          return <strong key={index}>{part.slice(2, -2)}</strong>;
        }
        if (part.startsWith("~~") && part.endsWith("~~") && part.length > 4) {
          return <del key={index} className="text-muted-foreground">{part.slice(2, -2)}</del>;
        }
        if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
          return <em key={index}>{part.slice(1, -1)}</em>;
        }
        const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
        if (link) {
          const [, label, href] = link;
          return (
            <button
              key={index}
              type="button"
              title={`复制链接：${href}`}
              onClick={() => void copyText(href, "已复制链接")}
              className="inline font-medium text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:decoration-primary"
            >
              {label}
            </button>
          );
        }
        return <span key={index}>{part}</span>;
      })}
    </>
  );
}

type MarkdownBlock =
  | { kind: "paragraph"; lines: string[] }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "quote"; lines: string[] }
  | { kind: "table"; header: string[]; rows: string[][] }
  | { kind: "rule" };

const blockStart = /^(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+|(?:---+|\*\*\*+|___+)\s*$)/;

function splitTableRow(line: string) {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|")) text = text.slice(0, -1);
  return text.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string) {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{2,}:?$/.test(cell.replace(/\s+/g, "")));
}

function parseMarkdownBlocks(text: string): MarkdownBlock[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line.trim());
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2].replace(/\s+#+$/, "") });
      index += 1;
      continue;
    }
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      blocks.push({ kind: "rule" });
      index += 1;
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
        quoteLines.push(lines[index].replace(/^\s*>\s?/, ""));
        index += 1;
      }
      blocks.push({ kind: "quote", lines: quoteLines });
      continue;
    }
    const unordered = /^\s*[-*+]\s+(.*)$/.exec(line);
    const ordered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (unordered || ordered) {
      const isOrdered = Boolean(ordered);
      const items: string[] = [];
      while (index < lines.length) {
        const match = isOrdered ? /^\s*\d+[.)]\s+(.*)$/.exec(lines[index]) : /^\s*[-*+]\s+(.*)$/.exec(lines[index]);
        if (!match) break;
        items.push(match[1]);
        index += 1;
      }
      blocks.push({ kind: "list", ordered: isOrdered, items });
      continue;
    }
    if (line.includes("|") && index + 1 < lines.length && isTableSeparator(lines[index + 1])) {
      const header = splitTableRow(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && lines[index].trim() && lines[index].includes("|")) {
        const cells = splitTableRow(lines[index]);
        rows.push(header.map((_, cellIndex) => cells[cellIndex] ?? ""));
        index += 1;
      }
      blocks.push({ kind: "table", header, rows });
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length && lines[index].trim()) {
      const current = lines[index];
      if (paragraph.length && blockStart.test(current.trim())) break;
      paragraph.push(current);
      index += 1;
    }
    blocks.push({ kind: "paragraph", lines: paragraph });
  }
  return blocks;
}

function MarkdownText({ content }: { content: string }) {
  return (
    <div className="space-y-2 leading-6 break-words">
      {parseMarkdownBlocks(content).map((block, index) => {
        if (block.kind === "heading") {
          return (
            <p
              key={index}
              className={cn(
                "font-semibold text-foreground",
                block.level <= 1 ? "text-[13px]" : block.level === 2 ? "text-xs" : "text-caption",
              )}
            >
              <InlineText text={block.text} />
            </p>
          );
        }
        if (block.kind === "rule") return <hr key={index} className="border-border" />;
        if (block.kind === "quote") {
          return (
            <blockquote key={index} className="border-l-2 border-border pl-2.5 text-muted-foreground">
              {block.lines.map((line, lineIndex) => (
                <p key={lineIndex} className="whitespace-pre-wrap"><InlineText text={line} /></p>
              ))}
            </blockquote>
          );
        }
        if (block.kind === "list") {
          const List = block.ordered ? "ol" : "ul";
          return (
            <List key={index} className={cn("space-y-1 pl-4", block.ordered ? "list-decimal" : "list-disc")}>
              {block.items.map((item, itemIndex) => (
                <li key={itemIndex} className="pl-0.5"><InlineText text={item} /></li>
              ))}
            </List>
          );
        }
        if (block.kind === "table") {
          return (
            <div key={index} className="overflow-x-auto rounded-lg border border-border bg-panel">
              <table className="w-full border-collapse text-left text-caption">
                <thead className="bg-panel-subtle text-muted-foreground">
                  <tr>
                    {block.header.map((cell, cellIndex) => (
                      <th key={cellIndex} className="border-b border-border px-2.5 py-1.5 font-medium whitespace-nowrap">
                        <InlineText text={cell} />
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, rowIndex) => (
                    <tr key={rowIndex} className="border-t border-border/70 first:border-t-0">
                      {row.map((cell, cellIndex) => (
                        <td key={cellIndex} className="px-2.5 py-1.5 align-top"><InlineText text={cell} /></td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return <p key={index} className="whitespace-pre-wrap"><InlineText text={block.lines.join("\n")} /></p>;
      })}
    </div>
  );
}

function CodeBlock({ code, language }: { code: string; language: string }) {
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-panel">
      <div className="flex items-center justify-between border-b border-border bg-panel-subtle px-2.5 py-1 text-micro text-muted-foreground">
        <span className="font-mono uppercase">{language || "code"}</span>
        <button
          type="button"
          onClick={() => void copyText(code, "已复制代码")}
          className="inline-flex items-center gap-1 rounded px-1 py-0.5 transition-colors hover:bg-muted hover:text-foreground"
        >
          <Copy className="size-3" />复制
        </button>
      </div>
      <pre className="max-h-64 overflow-auto p-2.5 font-mono text-caption leading-5"><code>{code}</code></pre>
    </div>
  );
}

function MessageContentInner({ content }: { content: string }) {
  const blocks = content.split(/(```[\s\S]*?```|```[\s\S]*$)/g);
  return (
    <div className="space-y-2 leading-6 break-words">
      {blocks.map((block, index) => {
        if (block.startsWith("```")) {
          const closed = block.length > 3 && block.endsWith("```");
          const body = block.slice(3, closed ? -3 : undefined);
          const newline = body.indexOf("\n");
          const language = newline >= 0 ? body.slice(0, newline).trim() : "";
          const code = newline >= 0 ? body.slice(newline + 1).replace(/\n$/, "") : body;
          return <CodeBlock key={index} code={code} language={language} />;
        }
        if (!block.trim()) return null;
        return <MarkdownText key={index} content={block} />;
      })}
    </div>
  );
}

const MessageContent = memo(MessageContentInner);

function TraceLines({ lines }: { lines: string[] }) {
  return (
    <div className="mt-2 space-y-1 font-mono text-micro leading-4">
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

export const useConversation = create<Conversation>((set, get) => ({
  scope: "",
  messages: [],
  pending: false,
  streaming: undefined,
  streamingReasoning: undefined,
  stopped: false,
  setScope(scope) {
    if (scope !== get().scope) {
      set({
        scope,
        messages: [],
        pending: false,
        streaming: undefined,
        streamingReasoning: undefined,
        error: undefined,
        stopped: false,
      });
    }
  },
  async send(config, text, run, options) {
    const { scope, pending, messages, error } = get();
    if (scope !== conversationScope(config) || pending) return false;
    if (options?.signal?.aborted) return false;
    if (!text && !error && messages[messages.length - 1]?.role !== "user") return false;
    const context: ChatMessage[] = text
      ? [...(error ? messages.slice(0, -1) : messages), { role: "user", content: text }]
      : messages;
    const streamingReply = !(run && text);
    set({
      messages: context,
      pending: true,
      streaming: streamingReply ? "" : undefined,
      streamingReasoning: streamingReply ? "" : undefined,
      error: undefined,
      stopped: false,
    });
    const signal = options?.signal;
    const cancel = () => {
      if (options?.requestId) void assistantApi.cancel(options.requestId).catch(() => undefined);
    };
    signal?.addEventListener("abort", cancel, { once: true });
    let streamed = "";
    let reasoningText = "";
    let flushTimer: number | undefined;
    const clearFlush = () => {
      if (flushTimer !== undefined) {
        window.clearTimeout(flushTimer);
        flushTimer = undefined;
      }
    };
    const scheduleFlush = () => {
      if (flushTimer !== undefined) return;
      flushTimer = window.setTimeout(() => {
        flushTimer = undefined;
        if (get().messages === context) {
          set({ streaming: streamed, streamingReasoning: reasoningText });
        }
      }, 40);
    };
    const onDelta = (delta: string) => {
      streamed += delta;
      scheduleFlush();
    };
    const onReasoning = (delta: string) => {
      reasoningText += delta;
      scheduleFlush();
    };
    try {
      const reply = run && text
        ? await runAgent(config, text, run, recentAgentHistory(context.slice(0, -1)))
        : await assistantApi.send(config, recentContext(context), false, options?.requestId, onDelta, onReasoning);
      clearFlush();
      if (get().messages === context) {
        set({
          messages: [
            ...context,
            {
              role: "assistant",
              content: reply,
              reasoning: reasoningText || undefined,
              trace: run?.trace.length ? [...run.trace] : undefined,
            },
          ],
          pending: false,
          streaming: undefined,
          streamingReasoning: undefined,
        });
      }
      return true;
    } catch (reason) {
      clearFlush();
      if (get().messages === context) {
        const aborted = Boolean(signal?.aborted || run?.signal.aborted);
        if (aborted && !(run && text) && streamed.trim()) {
          set({
            messages: [
              ...context,
              {
                role: "assistant",
                content: streamed,
                reasoning: reasoningText || undefined,
                stopped: true,
              },
            ],
            pending: false,
            streaming: undefined,
            streamingReasoning: undefined,
            error: undefined,
            stopped: false,
          });
          return false;
        }
        set({
          pending: false,
          streaming: undefined,
          streamingReasoning: undefined,
          error: aborted ? (run ? "任务已停止，已执行的操作不会回滚" : "已停止生成") : assistantError(reason),
          stopped: aborted,
        });
      }
      return false;
    } finally {
      clearFlush();
      signal?.removeEventListener("abort", cancel);
    }
  },
  async regenerate(config, options) {
    const { scope, pending, messages, error, stopped } = get();
    if (scope !== conversationScope(config) || pending || error || stopped) return false;
    const last = messages[messages.length - 1];
    if (!last || last.role !== "assistant" || last.trace?.length) return false;
    set({ messages: messages.slice(0, -1), streaming: undefined, streamingReasoning: undefined, error: undefined, stopped: false });
    return get().send(config, undefined, undefined, options);
  },
  async edit(config, index, text, run, options) {
    const { scope, pending, messages } = get();
    if (scope !== conversationScope(config) || pending) return false;
    const target = messages[index];
    if (!target || target.role !== "user" || !text.trim()) return false;
    set({
      messages: messages.slice(0, index),
      streaming: undefined,
      streamingReasoning: undefined,
      error: undefined,
      stopped: false,
    });
    return get().send(config, text, run, options);
  },
  editFailed() {
    if (get().error || get().stopped) {
      set({
        messages: get().messages.slice(0, -1),
        streaming: undefined,
        streamingReasoning: undefined,
        error: undefined,
        stopped: false,
      });
    }
  },
  reset() {
    if (!get().pending) {
      set({ messages: [], streaming: undefined, streamingReasoning: undefined, error: undefined, stopped: false });
    }
  },
}));

export function AssistantPanel({ onConfigure, onClose, target, control, active = true }: {
  onConfigure: () => void;
  onClose?: () => void;
  target?: Target;
  control?: AgentControl;
  active?: boolean;
}) {
  const client = useQueryClient();
  const [enabled, setEnabled] = useState(readAgentMode);
  const [trace, setTrace] = useState<string[]>([]);
  const [agentReasoning, setAgentReasoning] = useState("");
  const [runId, setRunId] = useState(0);
  const [pendingSql, setPendingSql] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<AgentConfirmation | null>(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ right: number; bottom: number } | null>(null);
  const [modelSearch, setModelSearch] = useState("");
  const [activeModelIndex, setActiveModelIndex] = useState(0);
  const [manualOpen, setManualOpen] = useState(false);
  const [manualModel, setManualModel] = useState("");
  const [savingConfig, setSavingConfig] = useState(false);
  const [voiceState, setVoiceState] = useState<VoiceInputState>({ status: "idle", seconds: 0, level: 0, pendingSegments: 0 });
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const sqlConfirm = useRef<{ resolve: (confirmed: boolean) => void } | null>(null);
  const actionConfirm = useRef<{ resolve: (confirmed: boolean) => void } | null>(null);
  const controller = useRef<AbortController | null>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const voiceControls = useRef<VoiceInputControls | null>(null);
  const scrollContainer = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const config = useAssistantConfig();
  const conversation = useConversation();
  const [draft, setDraft] = useState("");
  const draftRef = useRef("");
  const input = useRef<HTMLTextAreaElement>(null);
  const pendingSelection = useRef<number | null>(null);
  const configured = config.data?.hasApiKey ? config.data : undefined;
  const configError = config.isError ? assistantError(config.error) : null;
  const configuredConfig = configured ? cleanAssistantConfig(configured) : undefined;
  const scope = configured ? conversationScope(configured) : "";
  const currentConversation = conversation.scope === scope ? conversation : undefined;
  const { messages = [], pending, streaming, streamingReasoning, error, stopped } = currentConversation ?? {};
  const setScope = conversation.setScope;
  const loading = isTauri() && config.isPending;
  const modelsQuery = useQuery({
    queryKey: ["assistant-models", configured?.provider, configured?.baseUrl],
    queryFn: () => assistantApi.listModels(configuredConfig!),
    enabled: Boolean(configuredConfig) && isTauri() && active,
    retry: false,
    staleTime: 5 * 60_000,
  });

  useEffect(() => {
    if (!active) {
      voiceControls.current?.cancel();
      setModelMenuOpen(false);
      return;
    }
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [active]);

  useEffect(() => {
    if (!loading) setScope(scope);
    setDraft("");
    draftRef.current = "";
    setEditingIndex(null);
    setTrace([]);
    setAgentReasoning("");
    setModelMenuOpen(false);
    setMenuPos(null);
    setVoiceState({ status: "idle", seconds: 0, level: 0, pendingSegments: 0 });
    stickToBottom.current = true;
    setShowScrollButton(false);
    return () => controller.current?.abort();
  }, [scope, loading, setScope]);

  useEffect(() => {
    if (!stickToBottom.current) return;
    const container = scrollContainer.current;
    if (container) container.scrollTop = container.scrollHeight;
  }, [messages, pending, streaming, streamingReasoning, error, stopped, trace, agentReasoning, pendingSql]);

  useEffect(() => {
    draftRef.current = draft;
    const node = input.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 160)}px`;
  }, [draft]);

  useEffect(() => {
    const position = pendingSelection.current;
    if (position === null) return;
    pendingSelection.current = null;
    const node = input.current;
    if (!node) return;
    node.focus();
    const end = Math.min(position, node.value.length);
    node.setSelectionRange(end, end);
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
    if (pending || savingConfig || !configured || voiceState.status !== "idle") return;
    if (modelMenuOpen) {
      setModelMenuOpen(false);
      return;
    }
    const rect = modelButtonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(368, window.innerWidth - 16);
    setMenuPos({
      right: Math.max(8, Math.min(window.innerWidth - rect.right, window.innerWidth - width - 8)),
      bottom: Math.max(8, window.innerHeight - rect.top + 8),
    });
    setModelSearch("");
    setActiveModelIndex(0);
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

  function beginRequest() {
    const abort = new AbortController();
    controller.current = abort;
    stickToBottom.current = true;
    setShowScrollButton(false);
    abort.signal.addEventListener("abort", () => { settleSqlConfirm(false); settleActionConfirm(false); }, { once: true });
    return abort;
  }

  function finishRequest(abort: AbortController) {
    if (controller.current === abort) controller.current = null;
  }

  function sendMessage(raw: string) {
    const text = raw.trim();
    if (!configured || !text || pending || voiceState.status !== "idle") return;
    setModelMenuOpen(false);
    const editIndex = editingIndex;
    setEditingIndex(null);
    setDraft("");
    draftRef.current = "";
    if (enabled) {
      const abort = beginRequest();
      setRunId((id) => id + 1);
      const lines = [targetLabel(target)];
      setTrace(lines);
      setAgentReasoning("");
      let reasoning = "";
      let reasoningTimer: number | undefined;
      const clearReasoningTimer = () => {
        if (reasoningTimer !== undefined) {
          window.clearTimeout(reasoningTimer);
          reasoningTimer = undefined;
        }
      };
      const resetReasoning = () => {
        clearReasoningTimer();
        reasoning = "";
        setAgentReasoning("");
      };
      const appendReasoning = (delta: string) => {
        if (!delta || abort.signal.aborted) return;
        reasoning += delta;
        if (reasoningTimer !== undefined) return;
        reasoningTimer = window.setTimeout(() => {
          reasoningTimer = undefined;
          setAgentReasoning(reasoning);
        }, 40);
      };
      const run: AgentRun = {
        target,
        control,
        signal: abort.signal,
        trace: lines,
        confirmSql: (sql) => confirmAgentSql(sql, abort.signal),
        confirmAction: (request) => confirmAgentAction(request, abort.signal),
        onReasoning: appendReasoning,
        log: line => {
          if (abort.signal.aborted) return;
          resetReasoning();
          lines.push(line);
          setTrace([...lines]);
        },
        refresh: () => {
          for (const key of ["tables", "tableMetadata", "table-data", "sqlHistory", "sql-history", "connections", "sessions", "databases", "redis-status", "redis"]) {
            void client.invalidateQueries({ queryKey: [key] });
          }
        },
      };
      const pendingEdit = editIndex !== null
        ? conversation.edit(configured, editIndex, text, run)
        : conversation.send(configured, text, run);
      void pendingEdit.then((done) => {
        resetReasoning();
        // The finished run is rendered inside its reply, so drop the live copy.
        if (done) setTrace([]);
      }).finally(() => {
        clearReasoningTimer();
        finishRequest(abort);
      });
      return;
    }
    const abort = beginRequest();
    setTrace([]);
    setAgentReasoning("");
    const requestId = crypto.randomUUID();
    const pendingSend = editIndex !== null
      ? conversation.edit(configured, editIndex, text, undefined, { requestId, signal: abort.signal })
      : conversation.send(configured, text, undefined, { requestId, signal: abort.signal });
    void pendingSend.finally(() => finishRequest(abort));
  }

  function startEdit(index: number, content: string) {
    if (pending || voiceState.status !== "idle") return;
    const next = content.slice(0, 6_000);
    const previous = draftRef.current;
    setEditingIndex(index);
    draftRef.current = next;
    setDraft(next);
    if (next === previous) {
      pendingSelection.current = null;
      const node = input.current;
      if (node) {
        node.focus();
        node.setSelectionRange(next.length, next.length);
      }
    } else {
      pendingSelection.current = next.length;
    }
  }

  function cancelEdit() {
    setEditingIndex(null);
    draftRef.current = "";
    pendingSelection.current = null;
    setDraft("");
  }

  function retryLast() {
    if (!configured || pending || voiceState.status !== "idle") return;
    const abort = beginRequest();
    const requestId = crypto.randomUUID();
    void conversation.send(configured, undefined, undefined, { requestId, signal: abort.signal })
      .finally(() => finishRequest(abort));
  }

  function regenerateLast() {
    if (!configured || pending || voiceState.status !== "idle") return;
    const abort = beginRequest();
    const requestId = crypto.randomUUID();
    void conversation.regenerate(configured, { requestId, signal: abort.signal })
      .finally(() => finishRequest(abort));
  }

  function appendTranscript(raw: string) {
    const text = raw.trim();
    if (!text) return;
    const current = draftRef.current;
    const node = input.current;
    const atCurrentValue = Boolean(node && node.value === current);
    const rawStart = atCurrentValue ? node?.selectionStart ?? current.length : current.length;
    const rawEnd = atCurrentValue ? node?.selectionEnd ?? rawStart : current.length;
    const start = Math.min(rawStart, current.length);
    const end = Math.min(Math.max(rawEnd, start), current.length);
    const before = current.slice(0, start);
    const inserted = `${needsTranscriptSpace(before, text) ? " " : ""}${text}`;
    const next = `${before}${inserted}${current.slice(end)}`.slice(0, 6_000);
    draftRef.current = next;
    pendingSelection.current = Math.min(start + inserted.length, next.length);
    setDraft(next);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    sendMessage(draft);
  }

  function toggleAgentMode() {
    setEnabled((value) => {
      const next = !value;
      writeAgentMode(next);
      return next;
    });
  }

  async function copyConversation() {
    await copyText(messages.map((message) =>
      `${message.role === "user" ? "我" : "AI"}\n${message.content}`,
    ).join("\n\n"), "已复制对话");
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
  const activeModelOption = modelOptions.length
    ? modelOptions[Math.min(activeModelIndex, modelOptions.length - 1)]
    : undefined;
  const suggestions = enabled
    ? target?.dialect === "redis"
      ? ["查看当前 Redis 库有哪些键", "查看当前连接状态", "切换到工具箱并识别公网 IP"]
      : target
        ? ["查看当前数据库有哪些表", "查看当前连接状态", "切换到工具箱的测速页"]
        : ["把主题切换为暗色", "打开工具箱并识别公网 IP", "查看当前应用状态"]
    : target?.dialect === "redis"
      ? ["解释 Redis 常用数据结构及适用场景", "如何设计缓存过期策略？", "如何排查接口响应慢的问题？"]
      : ["帮我写一条统计每日新增用户的 SQL", "解释 SQL 索引失效的常见原因", "如何排查接口响应慢的问题？"];

  return (
    <section aria-label="AI 对话" className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-panel">
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-panel px-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary-soft text-primary">
            <Sparkles className="size-3.5" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-xs font-semibold">{messages.length ? "AI 对话" : "新对话"}</h2>
            <p className="truncate text-[10px] leading-3 text-muted-foreground">
              {configured
                ? `${providers[configured.provider].label} · ${configured.model}`
                : configError ? "配置读取失败" : "尚未配置 AI 服务"}
            </p>
          </div>
        </div>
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
            onClick={() => {
              voiceControls.current?.cancel();
              conversation.reset();
              cancelEdit();
              setTrace([]);
            }}
          >
            <SquarePen className="size-3.5" />
          </Button>
          {onClose && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="关闭 AI 面板"
              title="关闭 AI 面板"
              onClick={() => {
                voiceControls.current?.cancel();
                onClose();
              }}
            >
              <X className="size-4" />
            </Button>
          )}
        </div>
      </header>

      <div className="relative min-h-0 flex-1">
        <div
          ref={scrollContainer}
          onScroll={(event) => {
            const node = event.currentTarget;
            const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
            stickToBottom.current = distance < 80;
            setShowScrollButton(distance > 160);
          }}
          className="h-full overflow-y-auto"
        >
        {!messages.length ? (
          <div className="relative flex min-h-full flex-col items-center justify-center overflow-hidden px-5 py-8 text-center">
            <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-44 bg-gradient-to-b from-primary/10 via-primary/5 to-transparent" />
            <div className="relative w-full max-w-[320px]">
              {loading ? (
                <p role="status" className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                  <LoaderCircle className="size-4 animate-spin" />读取 AI 配置…
                </p>
              ) : configured ? (
                <>
                  <div className="mx-auto grid size-14 place-items-center rounded-2xl border border-primary/15 bg-primary-soft text-primary shadow-xs">
                    <Sparkles className="size-6" />
                  </div>
                  <h3 className="mt-4 text-[15px] font-semibold tracking-tight">有什么可以帮你？</h3>
                  <p className="mt-1.5 text-caption leading-5 text-muted-foreground">
                    直接提问，或开启 Agent 让 AI 帮你操作 YBox
                  </p>
                  <div className="mt-5 space-y-1.5 text-left">
                    <p className="px-1 text-[10px] font-medium tracking-wide text-muted-foreground">试试这样问</p>
                    {suggestions.map((suggestion) => (
                      <button
                        key={suggestion}
                        type="button"
                        disabled={pending || voiceState.status !== "idle"}
                        title="点击直接发送"
                        onClick={() => sendMessage(suggestion)}
                        className="group flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-panel px-3 py-2.5 text-left text-xs text-muted-foreground shadow-xs transition-all hover:border-primary/30 hover:bg-primary-soft/30 hover:text-foreground disabled:opacity-50"
                      >
                        <span>{suggestion}</span>
                        <ArrowUp className="size-3.5 shrink-0 rotate-45 opacity-0 transition-opacity group-hover:opacity-60" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                  <p className="mt-4 inline-flex items-center gap-1.5 text-micro text-muted-foreground">
                    <Mic className="size-3" aria-hidden="true" />支持实时语音录入，说话时文字会自动写入输入框
                  </p>
                </>
              ) : configError ? (
                <>
                  <div className="mx-auto grid size-14 place-items-center rounded-2xl border border-danger/20 bg-danger-soft text-danger">
                    <AlertTriangle className="size-5" />
                  </div>
                  <h3 className="mt-4 text-[15px] font-semibold">读取 AI 配置失败</h3>
                  <p role="alert" className="mt-2 break-words text-xs leading-5 text-danger">{configError}</p>
                  <Button variant="secondary" size="sm" className="mt-4" onClick={() => void config.refetch()}>重试</Button>
                </>
              ) : (
                <>
                  <div className="mx-auto grid size-14 place-items-center rounded-2xl border border-border bg-panel-subtle text-muted-foreground">
                    <Sparkles className="size-5" />
                  </div>
                  <h3 className="mt-4 text-[15px] font-semibold">还没有配置 AI</h3>
                  <p className="mt-2 text-xs leading-5 text-muted-foreground">在设置中选择服务商，填入模型和 API Key 后即可对话。</p>
                  <Button variant="default" size="sm" className="mt-4" onClick={onConfigure}>去配置</Button>
                </>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-5 px-4 py-4" role="log" aria-label="对话消息">
            {messages.map((message, index) => (
              message.role === "user" ? (
                <div key={index} className="group flex flex-col items-end gap-1">
                  <div className="max-w-[88%] rounded-2xl rounded-br-md border border-primary/15 bg-primary-soft px-3.5 py-2.5 text-xs leading-6 break-words whitespace-pre-wrap text-foreground shadow-xs">
                    {message.content}
                  </div>
                  {!pending && voiceState.status === "idle" && (
                    <button
                      type="button"
                      title="编辑并重新发送"
                      onClick={() => startEdit(index, message.content)}
                      className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] text-muted-foreground opacity-60 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 hover:bg-muted hover:text-foreground"
                    >
                      <Pencil className="size-3" aria-hidden="true" />编辑
                    </button>
                  )}
                </div>
              ) : (
                <div key={index} className="flex gap-2.5">
                  <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg border border-primary/15 bg-primary-soft text-primary shadow-xs">
                    <Bot className="size-3.5" />
                  </span>
                  <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md border border-border bg-panel-subtle/70 px-3.5 py-3 text-xs shadow-xs">
                    {message.reasoning && (
                      <details className="mb-2 rounded-lg border border-border/70 bg-panel/60 px-2.5 py-2 text-caption">
                        <summary className="flex cursor-pointer select-none items-center gap-1.5 font-medium text-muted-foreground">
                          <Brain className="size-3.5" />思考过程
                        </summary>
                        <p className="mt-1.5 whitespace-pre-wrap break-words leading-5 text-muted-foreground">{message.reasoning}</p>
                      </details>
                    )}
                    <MessageContent content={message.content} />
                    {message.trace?.length ? (
                      <details className="mt-2 border-t border-border/70 pt-2 text-caption">
                        <summary className="cursor-pointer select-none text-muted-foreground">{`Agent 执行记录 · ${message.trace.length} 条`}</summary>
                        <TraceLines lines={message.trace} />
                      </details>
                    ) : null}
                    <div className="mt-2.5 flex items-center gap-1 border-t border-border/70 pt-2 text-caption text-muted-foreground">
                      {message.stopped && (
                        <span className="mr-auto inline-flex items-center gap-1 rounded-md bg-warning-soft px-1.5 py-0.5 text-[10px] font-medium text-warning">
                          <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />已停止生成
                        </span>
                      )}
                      <button
                        type="button"
                        aria-label="复制回复"
                        onClick={() => void copyText(message.content, "已复制回复")}
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors hover:bg-muted hover:text-foreground"
                      >
                        <Copy className="size-3" />复制
                      </button>
                      {!pending && index === messages.length - 1 && !message.trace?.length && (
                        <button
                          type="button"
                          aria-label="重新生成回复"
                          onClick={regenerateLast}
                          className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors hover:bg-muted hover:text-foreground"
                        >
                          <RefreshCw className="size-3" />重新生成
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )
            ))}
            {streaming !== undefined && (
              <div className="flex gap-2.5" aria-live="polite">
                <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg border border-primary/15 bg-primary-soft text-primary shadow-xs">
                  <Bot className="size-3.5" />
                </span>
                <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md border border-border bg-panel-subtle/70 px-3.5 py-3 text-xs shadow-xs">
                  {streamingReasoning && (
                    <details open={!streaming} className="mb-2 rounded-lg border border-border/70 bg-panel/60 px-2.5 py-2 text-caption">
                      <summary className="flex cursor-pointer select-none items-center gap-1.5 font-medium text-muted-foreground">
                        <Brain className="size-3.5" />思考过程
                      </summary>
                      <p className="mt-1.5 whitespace-pre-wrap break-words leading-5 text-muted-foreground">{streamingReasoning}</p>
                    </details>
                  )}
                  {streaming ? (
                    <MessageContent content={streaming} />
                  ) : streamingReasoning ? null : (
                    <p className="flex items-center gap-2 text-xs text-muted-foreground">
                      <LoaderCircle className="size-3.5 animate-spin" />正在等待模型回复…
                    </p>
                  )}
                  <p className="mt-2 flex items-center gap-1.5 border-t border-border/70 pt-2 text-caption text-muted-foreground">
                    <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-primary" />
                    {streamingReasoning && !streaming ? "正在思考…" : "正在生成回复…"}
                  </p>
                </div>
              </div>
            )}
            {trace.length > 0 && (
              <div key={runId} className="rounded-xl border border-border bg-panel p-2 text-xs shadow-xs">
                <div className="flex items-center gap-1.5 px-1 pb-1 text-caption font-medium text-muted-foreground">
                  <Sparkles className="size-3.5 text-primary" />Agent 执行记录
                </div>
                {agentReasoning && (
                  <details open className="mx-1 mb-1.5 rounded-lg border border-border/70 bg-panel/60 px-2.5 py-1.5 text-caption">
                    <summary className="flex cursor-pointer select-none items-center gap-1.5 font-medium text-muted-foreground">
                      <Brain className="size-3.5" />思考过程
                    </summary>
                    <p className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words leading-5 text-muted-foreground">{agentReasoning}</p>
                  </details>
                )}
                <div className="max-h-48 overflow-auto"><TraceLines lines={trace} /></div>
              </div>
            )}
            {pending && streaming === undefined && (
              <p role="status" className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
                <LoaderCircle className="size-3.5 animate-spin" /> {trace.length ? "Agent 处理中…" : "等待模型回复…"}
              </p>
            )}
            {error && (
              <div className={cn("rounded-xl border px-3 py-2.5 text-xs", stopped ? "border-border bg-panel-subtle" : "border-danger/20 bg-danger-soft")}>
                <p role={stopped ? "status" : "alert"} className={cn("flex items-start gap-2 leading-5 break-words", stopped ? "text-muted-foreground" : "text-danger")}>
                  {stopped ? <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-muted-foreground/60" /> : <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />}{error}
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {configured && !trace.length && <Button variant="secondary" size="sm" onClick={retryLast}>重试</Button>}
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
          </div>
        )}
        </div>
        {showScrollButton && (
          <button
            type="button"
            aria-label="滚动到底部"
            title="滚动到底部"
            onClick={() => {
              stickToBottom.current = true;
              setShowScrollButton(false);
              const node = scrollContainer.current;
              if (!node) return;
              if (typeof node.scrollTo === "function") {
                node.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
              } else {
                node.scrollTop = node.scrollHeight;
              }
            }}
            className="absolute right-4 bottom-3 z-10 grid size-8 place-items-center rounded-full border border-border bg-panel text-muted-foreground shadow-lg transition-colors hover:bg-muted hover:text-foreground"
          >
            <ArrowDown className="size-4" />
          </button>
        )}
      </div>

      {configured && (
        <form onSubmit={submit} className="shrink-0 border-t border-border bg-panel px-3 pb-3 pt-2.5">
          {editingIndex !== null && (
            <div className="mb-2 flex items-center justify-between gap-2 rounded-xl border border-primary/20 bg-primary-soft/50 px-3 py-1.5 text-caption text-muted-foreground">
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <Pencil className="size-3 shrink-0" aria-hidden="true" />
                <span className="truncate">正在编辑已发送的消息，发送后将重新生成后续回复</span>
              </span>
              <button
                type="button"
                onClick={cancelEdit}
                className="shrink-0 rounded-md px-1.5 py-0.5 text-primary transition-colors hover:bg-panel"
              >
                取消编辑
              </button>
            </div>
          )}
          {voiceState.status === "recording" && (
            <div role="status" className="mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-danger/20 bg-danger-soft/70 px-3 py-2 text-caption text-danger">
              <span className="relative flex size-2 shrink-0" aria-hidden="true">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-danger opacity-50" />
                <span className="relative inline-flex size-2 rounded-full bg-danger" />
              </span>
              <span className="shrink-0 font-medium">实时录入中</span>
              <span className="shrink-0 font-mono text-[11px] tabular-nums">{formatVoiceClock(voiceState.seconds)}</span>
              <span className="flex h-4 shrink-0 items-end gap-[2px]" aria-hidden="true">
                {[0.55, 0.9, 0.65, 1, 0.6].map((factor, index) => (
                  <span
                    key={index}
                    className="w-[3px] rounded-full bg-danger/70 transition-[height] duration-100"
                    style={{ height: `${3 + Math.round(Math.min(1, voiceState.level) * 13 * factor)}px` }}
                  />
                ))}
              </span>
              <span className="ml-auto flex shrink-0 items-center gap-1">
                <span className="mr-1 text-[10px] text-muted-foreground">
                  {voiceState.pendingSegments > 0 ? `转写中（${voiceState.pendingSegments}）` : "停顿后自动写入文字"}
                </span>
                <button
                  type="button"
                  onClick={() => voiceControls.current?.stop()}
                  className="inline-flex h-6 items-center rounded-md bg-panel px-2 text-[10px] font-medium text-foreground ring-1 ring-inset ring-danger/20 transition-colors hover:bg-muted"
                >
                  完成
                </button>
                <button
                  type="button"
                  onClick={() => voiceControls.current?.cancel()}
                  className="inline-flex h-6 items-center rounded-md px-2 text-[10px] text-muted-foreground transition-colors hover:bg-panel hover:text-foreground"
                >
                  取消
                </button>
              </span>
            </div>
          )}
          <div className="rounded-2xl border border-border bg-panel p-2 shadow-xs transition-all focus-within:border-primary/45 focus-within:ring-2 focus-within:ring-primary/10">
            <div className="flex flex-wrap items-center gap-1.5 px-1.5 pt-0.5">
              {target ? (
                <>
                  <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/60 bg-muted/60 px-2 py-0.5 text-caption text-muted-foreground">
                    <Database className="size-3 shrink-0" /><span className="truncate">{target.name}</span>
                  </span>
                  <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-border/60 bg-muted/60 px-2 py-0.5 text-caption text-muted-foreground">
                    <Box className="size-3 shrink-0" /><span className="truncate">{target.database || "未选择库"}</span>
                  </span>
                </>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-muted/60 px-2 py-0.5 text-caption text-muted-foreground">
                  <Database className="size-3" />未连接数据库
                </span>
              )}
            </div>
            <Textarea
              ref={input}
              value={draft}
              rows={2}
              maxLength={6_000}
              className="min-h-12 max-h-40 resize-none border-0 bg-transparent px-1.5 py-1.5 text-xs leading-5 shadow-none focus:ring-0"
              placeholder={enabled ? "输入你的问题，或描述要让 Agent 完成的操作" : "输入你的问题，我来帮你分析…"}
              aria-label="给 AI 的消息"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                if (event.shiftKey) return;
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }}
            />
            <div className="mt-1 flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={pending}
                aria-pressed={enabled}
                title={enabled ? "当前为 Agent 自动执行模式，点击切换为普通对话" : "当前为普通对话，点击启用 Agent 自动执行"}
                onClick={toggleAgentMode}
                className={cn(
                  "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-caption font-medium transition-colors disabled:opacity-50",
                  enabled
                    ? "bg-primary-soft text-primary ring-1 ring-inset ring-primary/15 hover:bg-primary-soft/80"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <Sparkles className="size-3.5" />{enabled ? "Agent · 自动" : "对话"}
              </button>
              {pending && (
                <Button type="button" size="sm" variant="secondary" className="h-7 px-2" onClick={() => controller.current?.abort()}>
                  {trace.length ? "停止后续操作" : "停止生成"}
                </Button>
              )}
              <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
                {configuredConfig && (
                  <VoiceInputButton
                    config={configuredConfig}
                    disabled={savingConfig}
                    onTranscript={appendTranscript}
                    onStateChange={setVoiceState}
                    onControls={(controls) => { voiceControls.current = controls; }}
                    showCancel={false}
                  />
                )}
                <button
                  ref={modelButtonRef}
                  type="button"
                  disabled={pending || savingConfig || voiceState.status !== "idle"}
                  onClick={toggleModelMenu}
                  aria-haspopup="menu"
                  aria-expanded={modelMenuOpen}
                  aria-label="选择模型"
                  className="inline-flex h-7 max-w-[170px] items-center gap-1.5 rounded-lg border border-border/70 bg-panel-subtle px-2 text-caption text-muted-foreground transition-colors hover:border-border-strong hover:bg-muted hover:text-foreground disabled:opacity-50"
                >
                  <span className={cn("size-2 shrink-0 rounded-full", modelTone(configured.model))} aria-hidden="true" />
                  <span className="truncate">{configured.model}</span>
                  <ChevronDown className="size-3 shrink-0" />
                </button>
                <button
                  type="submit"
                  disabled={!draft.trim() || pending || voiceState.status !== "idle"}
                  aria-label="发送消息"
                  title={voiceState.status !== "idle" ? "请先完成语音录入" : "发送消息（Enter）"}
                  className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground shadow-sm transition-all hover:bg-primary/90 hover:shadow disabled:opacity-35 disabled:shadow-none"
                >
                  {pending ? <LoaderCircle className="size-4 animate-spin" /> : <ArrowUp className="size-4" />}
                </button>
              </div>
            </div>
          </div>
          <div className="mt-1.5 flex items-start justify-between gap-3 px-1">
            <p className="text-micro leading-4 text-muted-foreground">
              {enabled
                ? `Agent 可切换页面、操作数据库与工具箱，高风险操作会先请求确认。支持实时语音录入，语音会发送给 ${configured.model} 转写。`
                : `Enter 发送，Shift+Enter 换行。支持实时语音录入（说话时自动转写并写入输入框），语音会发送给 ${configured.model} 转写。`}
            </p>
            {draft.length > 0 && (
              <span
                className={cn(
                  "shrink-0 font-mono text-[10px] tabular-nums",
                  draft.length >= 5_700 ? "text-warning" : "text-muted-foreground/70",
                )}
              >
                {draft.length}/6000
              </span>
            )}
          </div>
        </form>
      )}

      {configured && modelMenuOpen && menuPos && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label="选择模型"
          style={{ position: "fixed", right: menuPos.right, bottom: menuPos.bottom, zIndex: 90 }}
          className="flex max-h-[min(560px,calc(100vh-24px))] w-[368px] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-2xl border border-border bg-panel shadow-2xl"
        >
          <div className="shrink-0 p-2.5 pb-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <input
                value={modelSearch}
                onChange={(event) => {
                  setModelSearch(event.target.value);
                  setActiveModelIndex(0);
                }}
                onKeyDown={(event) => {
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    if (!modelOptions.length) return;
                    event.preventDefault();
                    setActiveModelIndex((index) => {
                      const current = Math.min(index, modelOptions.length - 1);
                      return event.key === "ArrowDown"
                        ? (current + 1) % modelOptions.length
                        : (current - 1 + modelOptions.length) % modelOptions.length;
                    });
                  } else if (event.key === "Enter") {
                    if (!activeModelOption) return;
                    event.preventDefault();
                    void selectModel(activeModelOption);
                  }
                }}
                placeholder="搜索模型"
                aria-label="搜索模型"
                autoFocus
                className="h-8 w-full rounded-xl border border-border bg-panel-subtle pr-2 pl-8 text-xs outline-none transition-colors focus:border-primary/60 focus:bg-panel"
              />
            </div>
          </div>
          <div className="flex shrink-0 items-center justify-between px-3 pb-1">
            <div className="flex items-center gap-1.5 text-caption font-semibold text-muted-foreground">
              <span className="grid size-5 place-items-center rounded-md bg-primary-soft text-primary">
                <Bot className="size-3" />
              </span>
              {providers[configured.provider].label}
            </div>
            <button
              type="button"
              aria-label="刷新模型列表"
              title="刷新模型列表"
              disabled={modelsQuery.isFetching}
              onClick={() => void modelsQuery.refetch()}
              className="grid size-6 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-50"
            >
              <RefreshCw className={cn("size-3", modelsQuery.isFetching && "animate-spin")} />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-2">
            {modelsQuery.isFetching && !modelsQuery.data && (
              <p role="status" className="flex items-center gap-1.5 px-2 py-2 text-caption text-muted-foreground">
                <LoaderCircle className="size-3 animate-spin" />正在获取模型列表…
              </p>
            )}
            {modelsQuery.isError && (
              <div className="mx-1 mb-1 rounded-lg border border-danger/20 bg-danger-soft px-2.5 py-2 text-caption text-danger">
                <p className="break-words">无法获取模型列表：{assistantError(modelsQuery.error)}</p>
                <button type="button" onClick={() => void modelsQuery.refetch()} className="mt-1 font-medium underline">重试</button>
              </div>
            )}
            {modelOptions.map((id, optionIndex) => (
              <button
                key={id}
                type="button"
                role="menuitemradio"
                aria-checked={id === configured.model}
                disabled={savingConfig}
                onClick={() => void selectModel(id)}
                onMouseEnter={() => setActiveModelIndex(optionIndex)}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition-colors hover:bg-muted disabled:opacity-50",
                  id === configured.model && "bg-primary-soft/60 ring-1 ring-inset ring-primary/15",
                  id !== configured.model && id === activeModelOption && "bg-muted/70",
                )}
              >
                <ModelAvatar id={id} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-medium">{modelLabel(id)}</span>
                  <span className="mt-0.5 block truncate font-mono text-[10px] text-muted-foreground">{id}</span>
                </span>
                {id === configured.model && <Check className="size-3.5 shrink-0 text-primary" />}
              </button>
            ))}
            {!modelsQuery.isFetching && !modelsQuery.isError && modelOptions.length === 0 && (
              <p className="px-2 py-2 text-caption text-muted-foreground">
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
                className="mt-1 flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-caption text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <Pencil className="size-3.5" />手动输入模型 ID
              </button>
            )}
          </div>
          <div className="shrink-0 space-y-3 border-t border-border bg-panel-subtle/50 p-3">
            <div className="flex items-center gap-2.5">
              <ModelAvatar id={configured.model} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold">{modelLabel(configured.model)}</div>
                <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">{configured.model}</div>
              </div>
              <span className="shrink-0 rounded-md bg-panel px-1.5 py-0.5 text-[10px] text-muted-foreground ring-1 ring-border">当前</span>
            </div>
            <div>
              <div className="flex items-center justify-between text-caption font-medium">
                <span>思考强度</span>
                <span className="font-normal text-muted-foreground">
                  {configured.reasoningEffort ? reasoningEffortLabels[configured.reasoningEffort] : reasoningEffortLabels.default}
                </span>
              </div>
              <div role="group" aria-label="思考强度" className="mt-1.5 grid grid-cols-4 gap-0.5 rounded-lg bg-muted p-0.5">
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
                        "h-7 rounded-md text-caption transition-colors disabled:opacity-50",
                        active ? "bg-panel font-semibold text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {option.value === "default" ? "默认" : option.label}
                    </button>
                  );
                })}
              </div>
              <p className="mt-1.5 text-[10px] leading-4 text-muted-foreground">非默认强度会随请求发送 reasoning_effort，部分模型可能忽略。</p>
            </div>
            <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg border border-border bg-panel px-2.5 py-2 text-[10px] text-muted-foreground">
              <span>服务商</span>
              <span className="truncate text-right text-foreground">{providers[configured.provider].label}</span>
              <span>Base URL</span>
              <span className="truncate text-right font-mono" title={configured.baseUrl}>{configured.baseUrl.replace(/^https?:\/\//, "")}</span>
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
            <pre className="max-h-72 overflow-auto bg-background p-4 font-mono text-caption leading-5 text-foreground">{pendingSql}</pre>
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
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all bg-background p-4 font-mono text-caption leading-5 text-foreground">{pendingAction.detail}</pre>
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
