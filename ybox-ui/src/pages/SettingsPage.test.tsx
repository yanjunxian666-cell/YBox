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
  useWorkspace.setState({
    theme: "light",
    accent: "neutral",
    navigationPosition: "side",
    showTableComments: true,
    showFieldTypes: true,
    confirmSqlQuery: false,
    confirmSqlInsert: true,
    confirmSqlUpdate: true,
    confirmSqlDelete: true,
    uiFontSize: 13,
    tableFontSize: 14,
    tableMonospace: false,
    editorFontSize: 13,
    editorLineNumbers: false,
    editorHighlightLine: false,
    editorWordWrap: true,
    editorAutoComplete: true,
    formatKeywordCase: "upper",
    formatIndentSize: 2,
    terminalTheme: "modern",
  });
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
    expect(screen.getByText("工作模块")).toBeInTheDocument();
    expect(screen.getByText(/Ctrl\/Cmd\+K/)).toBeInTheDocument();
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

  it("界面与表格字体独立保存，搜索可直达预览且不影响编辑器", async () => {
    const user = userEvent.setup();
    renderSettings();
    await user.type(screen.getByRole("textbox", { name: "搜索设置" }), "表格字号");
    expect(screen.getByRole("table", { name: "表格字体预览" })).toBeInTheDocument();
    await user.selectOptions(screen.getByRole("combobox", { name: "界面字号" }), "15");
    await user.selectOptions(screen.getByRole("combobox", { name: "表格字号" }), "18");
    await user.click(screen.getByRole("switch", { name: "单元格使用等宽字体" }));
    const expected = { uiFontSize: 15, tableFontSize: 18, tableMonospace: true, editorFontSize: 13 };
    expect(useWorkspace.getState()).toMatchObject(expected);
    expect(JSON.parse(localStorage.getItem("ybox-workspace")!).state).toMatchObject(expected);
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

  it("切换终端风格并保存偏好", async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole("radio", { name: "经典黑绿" }));
    expect(useWorkspace.getState().terminalTheme).toBe("classic");

    await user.click(screen.getByRole("radio", { name: "玻璃拟态" }));
    expect(useWorkspace.getState().terminalTheme).toBe("glass");
    expect(JSON.parse(localStorage.getItem("ybox-workspace")!).state.terminalTheme).toBe("glass");

    await user.type(screen.getByRole("textbox", { name: "搜索设置" }), "琥珀");
    expect(screen.getByRole("radio", { name: "复古琥珀" })).toBeInTheDocument();
  });

  it("数据库设置支持显示、确认、编辑器与格式化偏好", async () => {
    const user = userEvent.setup();
    const { container } = renderSettings();

    await user.click(screen.getByRole("button", { name: "数据库" }));
    for (const title of ["表与查询结果", "AI SQL 二次确认", "Redis 自动执行", "SQL 编辑器", "SQL 格式化"]) {
      expect(screen.getByRole("heading", { name: title })).toBeInTheDocument();
    }
    expect(screen.getByRole("switch", { name: "Redis 只读命令" })).toBeDisabled();

    await user.click(screen.getByRole("switch", { name: "显示表注释" }));
    expect(useWorkspace.getState().showTableComments).toBe(false);
    await user.click(screen.getByRole("switch", { name: "显示字段类型" }));
    expect(useWorkspace.getState().showFieldTypes).toBe(false);

    await user.click(screen.getByRole("switch", { name: "查询" }));
    expect(useWorkspace.getState().confirmSqlQuery).toBe(true);
    await user.click(screen.getByRole("switch", { name: "新增" }));
    expect(useWorkspace.getState().confirmSqlInsert).toBe(false);

    await user.selectOptions(screen.getByRole("combobox", { name: "编辑器字号" }), "14");
    expect(useWorkspace.getState().editorFontSize).toBe(14);
    await user.click(screen.getByRole("switch", { name: "显示行号" }));
    expect(useWorkspace.getState().editorLineNumbers).toBe(true);

    await user.selectOptions(screen.getByRole("combobox", { name: "关键字大小写" }), "lower");
    expect(useWorkspace.getState().formatKeywordCase).toBe("lower");
    expect(container.querySelector("pre")?.textContent).toContain("select\n  id,\n  title,\n  price\nfrom\n  products");
    await user.selectOptions(screen.getByRole("combobox", { name: "缩进宽度" }), "4");
    expect(useWorkspace.getState().formatIndentSize).toBe(4);
    expect(container.querySelector("pre")?.textContent).toContain("select\n    id,\n    title,\n    price\nfrom\n    products");
  });
});
