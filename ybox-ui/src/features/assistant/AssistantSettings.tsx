import { useState, type FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Eye, EyeOff, LoaderCircle, Sparkles } from "lucide-react";
import { isTauri } from "@/services/tauri";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import {
  assistantApi,
  assistantConfigKey,
  assistantError,
  configFor,
  providers,
  useAssistantConfig,
  type AssistantConfig,
  type Provider,
} from "./assistant-api";

export function AssistantSettings() {
  const queryClient = useQueryClient();
  const native = isTauri();
  const saved = useAssistantConfig();
  const [draft, setDraft] = useState<AssistantConfig>();
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [pending, setPending] = useState<"save" | "test" | "clear">();
  const [notice, setNotice] = useState<{ text: string; success: boolean }>();
  const { provider, baseUrl, model, reasoningEffort, transcriptionModel } = draft ?? saved.data ?? configFor("deepseek");
  const transcriptionModelValue = transcriptionModel ?? "";
  const config: AssistantConfig = {
    provider,
    baseUrl,
    model,
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(provider !== "deepseek" && transcriptionModelValue.trim() ? { transcriptionModel: transcriptionModelValue.trim() } : {}),
  };
  const hasSavedKey = Boolean(
    saved.data?.hasApiKey && saved.data.provider === provider
      && saved.data.baseUrl === baseUrl.trim().replace(/\/+$/, ""),
  );

  function updateConfig(next: AssistantConfig) {
    setDraft(next);
    setNotice(undefined);
  }

  function selectProvider(next: Provider) {
    if (next === provider) return;
    updateConfig(saved.data?.provider === next ? saved.data : configFor(next));
    setApiKey("");
    setShowKey(false);
  }

  async function submit(action: "save" | "test" | "clear") {
    if (pending) return;
    setPending(action);
    setNotice(undefined);
    try {
      if (action === "test") {
        await assistantApi.testConnection(config, apiKey || undefined);
        setNotice({ text: "连接正常，模型已返回回复。", success: true });
      } else {
        const updated = await assistantApi.saveConfig(config, apiKey || undefined, action === "clear");
        queryClient.setQueryData(assistantConfigKey, updated);
        setDraft(undefined);
        setApiKey("");
        setShowKey(false);
        setNotice({ text: action === "clear" ? "已移除保存的 API Key。" : "AI 配置已保存。", success: true });
      }
    } catch (error) {
      setNotice({ text: assistantError(error), success: false });
    } finally {
      setPending(undefined);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit("save");
  }

  return (
    <section aria-label="AI 助手" className="@container min-w-0 rounded-2xl border border-border bg-panel p-5">
      <div className="mb-4 flex items-center gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary-soft text-primary">
          <Sparkles className="size-5" />
        </span>
        <div className="min-w-0">
          <div className="text-[13px] font-medium">AI 助手</div>
          <p className="mt-0.5 text-xs leading-5 text-muted-foreground">配置 OpenAI 兼容服务，用于对话、实时语音转写与 Agent 操控</p>
        </div>
      </div>
      <form onSubmit={save} className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-b border-border pb-4">
          <div>
            <div className="text-[13px] font-medium">服务商</div>
            <p className="mt-1 text-xs text-muted-foreground">兼容 OpenAI Chat Completions 协议</p>
          </div>
          <div aria-label="AI 服务商" role="group" className="flex max-w-full flex-wrap gap-0.5 rounded-lg border border-border bg-panel p-0.5">
            {(Object.keys(providers) as Provider[]).map((id) => (
              <Button
                key={id}
                size="sm"
                variant={provider === id ? "default" : "ghost"}
                aria-pressed={provider === id}
                disabled={Boolean(pending)}
                onClick={() => selectProvider(id)}
              >
                {providers[id].label}
              </Button>
            ))}
          </div>
        </div>

        <div className="grid gap-4 @min-[550px]:grid-cols-2">
          <label className="min-w-0 space-y-1.5">
            <span className="block text-xs text-muted-foreground">Base URL</span>
            <Input
              required
              type="url"
              value={baseUrl}
              disabled={Boolean(pending)}
              placeholder="https://api.example.com/v1"
              onChange={(event) => {
                updateConfig({ ...config, baseUrl: event.target.value });
              }}
            />
          </label>
          <label className="min-w-0 space-y-1.5">
            <span className="block text-xs text-muted-foreground">模型</span>
            <Input required value={model} disabled={Boolean(pending)} placeholder="模型名称" onChange={(event) => updateConfig({ ...config, model: event.target.value })} />
          </label>
        </div>

        <label className="block min-w-0 space-y-1.5">
          <span className="block text-xs text-muted-foreground">语音识别模型（可选）</span>
          <Input
            value={provider === "deepseek" ? "" : transcriptionModelValue}
            disabled={Boolean(pending) || provider === "deepseek"}
            placeholder={provider === "deepseek" ? "DeepSeek 使用内置语音识别，无需填写" : provider === "qwen" ? "qwen3-asr-flash" : "whisper-1"}
            onChange={(event) => updateConfig({ ...config, transcriptionModel: event.target.value })}
          />
          <span className="block text-[11px] leading-5 text-muted-foreground">
            留空使用默认模型；AI 对话中的实时语音录入会按停顿分段发送到当前服务商转写。
          </span>
        </label>

        <div className="space-y-1.5">
          <label className="block text-xs text-muted-foreground" htmlFor="ybox-ai-key">API Key</label>
          <div className="relative">
            <Input
              id="ybox-ai-key"
              type={showKey ? "text" : "password"}
              value={apiKey}
              autoComplete="off"
              spellCheck={false}
              disabled={!native || Boolean(pending)}
              placeholder={hasSavedKey ? "已保存，留空继续使用当前密钥" : "密钥保存在系统凭据管理器"}
              className="pr-9"
              onChange={(event) => {
                setApiKey(event.target.value);
                setNotice(undefined);
              }}
            />
            <Button
              variant="ghost"
              size="icon-sm"
              title={showKey ? "隐藏密钥" : "显示密钥"}
              aria-label={showKey ? "隐藏密钥" : "显示密钥"}
              className="absolute inset-y-0 right-1 my-auto"
              disabled={!apiKey || Boolean(pending)}
              onClick={() => setShowKey((value) => !value)}
            >
              {showKey ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          {hasSavedKey && (
            <Button variant="ghost" className="mr-auto" disabled={Boolean(pending)} onClick={() => void submit("clear")}>
              移除已保存密钥
            </Button>
          )}
          <Button type="submit" disabled={!native || saved.isPending || Boolean(pending) || !baseUrl.trim() || !model.trim()}>
            {pending === "save" && <LoaderCircle className="size-3.5 animate-spin" />}
            保存配置
          </Button>
          <Button
            variant="default"
            disabled={!native || Boolean(pending) || !(apiKey.trim() || hasSavedKey) || !baseUrl.trim() || !model.trim()}
            onClick={() => void submit("test")}
          >
            {pending === "test" && <LoaderCircle className="size-3.5 animate-spin" />}
            测试连接
          </Button>
        </div>
      </form>
      {notice && (
        <p role={notice.success ? "status" : "alert"} className={cn("mt-3 text-xs", notice.success ? "text-success" : "text-danger")}>
          {notice.text}
        </p>
      )}
      {!native && <p className="mt-3 text-xs text-muted-foreground">请在桌面应用中保存密钥和连接 AI 服务。</p>}
      {saved.isError && !notice && <p role="alert" className="mt-3 text-xs text-danger">{assistantError(saved.error)}</p>}
    </section>
  );
}
