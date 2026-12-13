import { useEffect, useRef, useState, type FormEvent } from "react";
import { Copy, LoaderCircle, Send, Sparkles, SquarePen, X } from "lucide-react";
import { toast } from "sonner";
import { create } from "zustand";
import { Button } from "../ui/Button";
import { Textarea } from "../ui/Input";
import { cn } from "../../lib/utils";
import { isTauri } from "../../services/tauri";
import { assistantApi, assistantError, providers, useAssistantConfig, type AssistantConfig, type ChatMessage } from "./assistant-api";

interface Conversation {
  scope: string;
  messages: ChatMessage[];
  pending: boolean;
  error?: string;
  setScope: (scope: string) => void;
  send: (config: AssistantConfig, text?: string) => Promise<void>;
  reset: () => void;
}

function conversationScope(config: AssistantConfig) {
  return JSON.stringify([config.provider, config.baseUrl, config.model]);
}

function recentContext(messages: ChatMessage[]) {
  const encoder = new TextEncoder();
  let byteCount = 0;
  let start = messages.length;
  while (start > 0 && messages.length - start < 31) {
    const next = byteCount + encoder.encode(messages[start - 1].content).length;
    if (next > 120_000) break;
    byteCount = next;
    start--;
  }
  if (messages[start]?.role === "assistant") start++;
  return messages.slice(start);
}

const useConversation = create<Conversation>((set, get) => ({
  scope: "",
  messages: [],
  pending: false,
  setScope(scope) {
    if (scope !== get().scope) set({ scope, messages: [], pending: false, error: undefined });
  },
  async send(config, text) {
    const { scope, pending, messages, error } = get();
    if (scope !== conversationScope(config) || pending || (!text && !error)) return;
    const context: ChatMessage[] = text
      ? [...(error ? messages.slice(0, -1) : messages), { role: "user", content: text }]
      : messages;
    set({ messages: context, pending: true, error: undefined });
    try {
      const reply = await assistantApi.send(config, recentContext(context));
      if (get().messages === context) {
        set({ messages: [...context, { role: "assistant", content: reply }], pending: false });
      }
    } catch (error) {
      if (get().messages === context) set({ pending: false, error: assistantError(error) });
    }
  },
  reset() {
    if (!get().pending) set({ messages: [], error: undefined });
  },
}));

export function AssistantPanel({ onConfigure, onClose }: { onConfigure: () => void; onClose?: () => void }) {
  const config = useAssistantConfig();
  const conversation = useConversation();
  const [draft, setDraft] = useState("");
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
  }, [scope, loading, setScope]);

  useEffect(() => {
    scrollTarget.current?.scrollIntoView({ block: "end" });
  }, [messages, pending, error]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!configured || !draft.trim() || pending) return;
    void conversation.send(configured, draft.trim());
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
            onClick={() => { conversation.reset(); setDraft(""); }}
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
                </div>
              </div>
            ))}
            {pending && (
              <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
                <LoaderCircle className="size-3.5 animate-spin" /> 等待模型回复…
              </p>
            )}
            {error && (
              <div className="space-y-2">
                <p role="alert" className="text-xs leading-5 break-words text-danger">{error}</p>
                {configured && <Button variant="secondary" size="sm" onClick={() => void conversation.send(configured)}>重试</Button>}
              </div>
            )}
            <div ref={scrollTarget} />
          </div>
        )}
      </div>

      {configured && (
        <form onSubmit={submit} className="shrink-0 border-t border-border bg-panel p-3">
          <Textarea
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
    </section>
  );
}
