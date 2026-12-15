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

export interface AssistantConfig {
  provider: Provider;
  baseUrl: string;
  model: string;
}

export interface SavedAssistantConfig extends AssistantConfig {
  hasApiKey: boolean;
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
  send: (config: AssistantConfig, messages: ChatMessage[], agent = false, requestId?: string) =>
    invoke<string>("send_ai_chat", {
      config,
      messages: messages.map(({ role, content }) => ({ role, content })),
      agent,
      requestId,
    }),
  cancel: (requestId: string) => invoke<void>("cancel_ai_chat", { requestId }),
};

export function assistantError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
