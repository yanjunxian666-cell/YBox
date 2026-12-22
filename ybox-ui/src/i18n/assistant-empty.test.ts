import { describe, expect, it } from "vitest";
import { translateText } from "./index";
describe("assistant empty state", () => {
  it("translates the not-configured state", () => {
    expect(translateText("还没有配置 AI", "en")).toBe("AI is not configured yet");
    expect(translateText("在设置中选择服务商，填入模型和 API Key 后即可对话。", "en")).toBe("Choose a provider in Settings, enter a model and API key, then start chatting.");
    expect(translateText("去配置", "en")).toBe("Configure");
  });
});
