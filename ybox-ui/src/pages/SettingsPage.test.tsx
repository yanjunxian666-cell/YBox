import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspace } from "../stores/workspace";
import { SettingsPage } from "./SettingsPage";

vi.mock("../services/tauri", () => ({
  isTauri: () => false,
  api: { setSetting: vi.fn() },
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function renderSettings() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SettingsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useWorkspace.setState({ theme: "light", accent: "neutral", navigationPosition: "side" });
});

describe("SettingsPage", () => {
  it("展示左侧分类并能在各分类间切换", async () => {
    const user = userEvent.setup();
    renderSettings();

    for (const label of ["外观", "常规与托盘", "数据库", "AI 助手", "关于我们"]) {
      expect(screen.getByRole("button", { name: label })).toBeInTheDocument();
    }
    expect(screen.getByRole("heading", { name: "外观" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "亮色" })).toHaveAttribute("aria-checked", "true");

    await user.click(screen.getByRole("button", { name: "常规与托盘" }));
    expect(screen.getByRole("heading", { name: "常规与托盘" })).toBeInTheDocument();
    expect(screen.getByText("启用系统托盘")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "数据库" }));
    expect(screen.getByRole("heading", { name: "数据库" })).toBeInTheDocument();
    expect(screen.getByText("默认每页行数")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "AI 助手" }));
    expect(screen.getByText("服务商")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "关于我们" }));
    expect(screen.getByText("本地数据")).toBeInTheDocument();
  });

  it("按关键词跨分类筛选设置", async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.type(screen.getByRole("textbox", { name: "搜索设置" }), "只读");
    expect(screen.getByRole("heading", { name: "搜索设置" })).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "新连接默认只读" })).toBeInTheDocument();
    expect(screen.queryByText("主题")).not.toBeInTheDocument();

    await user.clear(screen.getByRole("textbox", { name: "搜索设置" }));
    await user.type(screen.getByRole("textbox", { name: "搜索设置" }), "不存在的内容");
    expect(screen.getByText(/没有匹配/)).toBeInTheDocument();
  });

  it("切换主题与布局会更新工作区偏好", async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole("radio", { name: "暗色" }));
    expect(useWorkspace.getState().theme).toBe("dark");

    await user.click(screen.getByRole("radio", { name: /顶部导航/ }));
    expect(useWorkspace.getState().navigationPosition).toBe("top");

    await user.click(screen.getByRole("radio", { name: "靛蓝" }));
    expect(useWorkspace.getState().accent).toBe("indigo");
  });
});
