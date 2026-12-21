import { invoke } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import { isTauri } from "../../services/tauri";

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

export const assistantApi = {
  saveConfig: (config: AssistantConfig, apiKey?: string, clearKey?: boolean) =>
    invoke<SavedAssistantConfig>("save_ai_config", { config, apiKey, clearKey }),
  testConnection: (config: AssistantConfig, apiKey?: string) =>
    invoke<void>("test_ai_connection", { config, apiKey }),
  listModels: (config: AssistantConfig, apiKey?: string) =>
    invoke<string[]>("list_ai_models", { config: cleanAssistantConfig(config), apiKey }),
  send: (config: AssistantConfig, messages: ChatMessage[], agent = false, requestId?: string) =>
    invoke<string>("send_ai_chat", {
      config,
      messages: messages.map(({ role, content }) => ({ role, content })),
      agent,
      requestId,
    }),
  cancel: (requestId: string) => invoke<void>("cancel_ai_chat", { requestId }),
  transcribe: (config: AssistantConfig, audioBase64: string, language?: string) =>
    invoke<string>("transcribe_ai_audio", {
      config: cleanAssistantConfig(config),
      audioBase64,
      language: language ?? null,
    }),
};

export function assistantError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
