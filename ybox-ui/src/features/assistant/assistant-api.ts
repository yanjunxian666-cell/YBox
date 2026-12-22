import { errorMessage } from "@/lib/utils";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useQuery } from "@tanstack/react-query";
import { isTauri } from "@/services/tauri";

export const providers = {
  deepseek: { label: "DeepSeek", baseUrl: "https://api.deepseek.com", model: "deepseek-chat" },
  openai: { label: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini" },
  qwen: { label: "通义千问", baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  custom: { label: "自定义", baseUrl: "", model: "" },
} as const;

export type Provider = keyof typeof providers;
export type ReasoningEffort = "low" | "medium" | "high";

export interface AssistantConfig {
  provider: Provider;
  baseUrl: string;
  model: string;
  reasoningEffort?: ReasoningEffort | null;
  transcriptionModel?: string | null;
}

export interface SavedAssistantConfig extends AssistantConfig {
  hasApiKey: boolean;
}

export const reasoningEffortLabels: Record<ReasoningEffort | "default", string> = {
  default: "Provider 默认",
  low: "低",
  medium: "中",
  high: "高",
};

const modelNames: Record<string, string> = {
  "deepseek-chat": "DeepSeek Chat",
  "deepseek-reasoner": "DeepSeek Reasoner",
  "deepseek-flash": "DeepSeek Flash",
};

export function modelLabel(id: string) {
  return modelNames[id] ?? id.split(/[-_]/).filter(Boolean).map((part) =>
    part.length <= 3 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1)).join(" ");
}

export function cleanAssistantConfig(config: AssistantConfig): AssistantConfig {
  const transcriptionModel = config.transcriptionModel?.trim();
  return {
    provider: config.provider,
    baseUrl: config.baseUrl,
    model: config.model,
    ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {}),
    ...(transcriptionModel ? { transcriptionModel } : {}),
  };
}

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  /** Reasoning/thinking stream shown beside the reply; never sent to the AI service. */
  reasoning?: string;
  /** The reply was stopped by the user mid-stream; kept locally only. */
  stopped?: boolean;
  /** Agent execution log kept beside the message; never sent to the AI service. */
  trace?: string[];
}

export const assistantConfigKey = ["assistant-config"] as const;

export function configFor(provider: Provider): AssistantConfig {
  const { baseUrl, model } = providers[provider];
  return { provider, baseUrl, model };
}

export function useAssistantConfig() {
  return useQuery({
    queryKey: assistantConfigKey,
    queryFn: () => invoke<SavedAssistantConfig | null>("get_ai_config"),
    enabled: isTauri(),
  });
}

export interface ChatDeltaEvent {
  requestId: string;
  delta: string;
}

export const assistantApi = {
  saveConfig: (config: AssistantConfig, apiKey?: string, clearKey?: boolean) =>
    invoke<SavedAssistantConfig>("save_ai_config", { config, apiKey, clearKey }),
  testConnection: (config: AssistantConfig, apiKey?: string) =>
    invoke<void>("test_ai_connection", { config, apiKey }),
  listModels: (config: AssistantConfig, apiKey?: string) =>
    invoke<string[]>("list_ai_models", { config: cleanAssistantConfig(config), apiKey }),
  send: async (
    config: AssistantConfig,
    messages: ChatMessage[],
    agent = false,
    requestId?: string,
    onDelta?: (delta: string) => void,
    onReasoning?: (delta: string) => void,
  ) => {
    const unlisteners: Array<() => void> = [];
    if (requestId && !agent) {
      if (onDelta) {
        try {
          unlisteners.push(await listen<ChatDeltaEvent>("ai-chat-delta", (event) => {
            if (event.payload?.requestId === requestId && event.payload.delta) onDelta(event.payload.delta);
          }));
        } catch {
          // 非 Tauri 环境或事件系统不可用时退回一次性返回完整回复。
        }
      }
      if (onReasoning) {
        try {
          unlisteners.push(await listen<ChatDeltaEvent>("ai-chat-reasoning", (event) => {
            if (event.payload?.requestId === requestId && event.payload.delta) onReasoning(event.payload.delta);
          }));
        } catch {
          // 忽略推理增量事件不可用的情况。
        }
      }
    }
    try {
      return await invoke<string>("send_ai_chat", {
        config,
        messages: messages.map(({ role, content }) => ({ role, content })),
        agent,
        requestId,
      });
    } finally {
      for (const stop of unlisteners) stop();
    }
  },
  cancel: (requestId: string) => invoke<void>("cancel_ai_chat", { requestId }),
  transcribe: (config: AssistantConfig, audioBase64: string, language?: string) =>
    invoke<string>("transcribe_ai_audio", {
      config: cleanAssistantConfig(config),
      audioBase64,
      language: language ?? null,
    }),
};

export function assistantError(error: unknown) {
  return errorMessage(error);
}
