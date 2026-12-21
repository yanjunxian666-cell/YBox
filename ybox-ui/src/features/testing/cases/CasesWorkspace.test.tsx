import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { CasesWorkspace } from "./CasesWorkspace";
import { newDraft } from "@/features/testing/request/http-client";
import type { CaseReport, SavedCase } from "./test-cases";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const loginDraft = newDraft();
loginDraft.name = "登录";
loginDraft.method = "POST";
loginDraft.url = "https://api.example.com/login";

const adminDraft = newDraft();
adminDraft.name = "后台";
adminDraft.method = "GET";
adminDraft.url = "https://api.example.com/admin";

const loginCase: SavedCase = {
  id: "c1",
  name: "登录成功",
  group: "positive",
  draft: loginDraft,
  expectedStatus: 200,
  expectedText: "",
  assertions: [
    { id: "a1", enabled: true, type: "status", min: "200", max: "299" },
    { id: "a2", enabled: true, type: "json", path: "$.token", operator: "exists", value: "" },
    { id: "a3", enabled: false, type: "text", value: "ok" },
  ],
  extractions: [{ id: "e1", enabled: true, type: "json", path: "$.token", variable: "token" }],
};

const adminCase: SavedCase = {
  id: "c2",
  name: "未授权访问",
  group: "security",
  draft: adminDraft,
  expectedStatus: 401,
  expectedText: "",
  assertions: [{ id: "a4", enabled: true, type: "status", min: "401", max: "401" }],
};

const report: CaseReport = {
  id: "r1",
  date: "2026-12-19T10:00:00.000Z",
  total: 1,
  results: [{ id: "c1", caseId: "c1", name: "登录成功", group: "positive", state: "passed", status: 200, duration: 12 }],
};

function setup(overrides: Partial<ComponentProps<typeof CasesWorkspace>> = {}) {
  const props: ComponentProps<typeof CasesWorkspace> = {
    cases: [loginCase, adminCase],
    reports: [report],
    environments: { activeId: "e1", environments: [{ id: "e1", name: "默认环境", variables: { baseUrl: "https://api.example.com" } }] },
    runningId: null,
    batchRunning: false,
    runOptions: { retries: 0, stopOnFailure: false },
    onAdd: vi.fn(),
    onOpen: vi.fn(),
    onRun: vi.fn(),
    onRunAll: vi.fn(),
    onRunVisible: vi.fn(),
    onRunDataRows: vi.fn(),
    onStop: vi.fn(),
    onUpdate: vi.fn(async () => true),
    onDelete: vi.fn(),
    onDuplicate: vi.fn(),
    onImport: vi.fn(),
    onDeleteReport: vi.fn(),
    onClearReports: vi.fn(),
    onRunOptionsChange: vi.fn(),
    onEnvironmentsChange: vi.fn(async () => true),
    ...overrides,
  };
  render(<CasesWorkspace {...props} />);
  return props;
}

describe("CasesWorkspace", () => {
  it("展示断言与提取数量，并支持打开用例、搜索与清除筛选", async () => {
    const user = userEvent.setup();
    const props = setup();

    expect(screen.getByText("2 条断言 · 1 项提取")).toBeInTheDocument();
    expect(screen.getByText("1 条断言")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "打开 登录成功" }));
    expect(props.onOpen).toHaveBeenCalledWith(loginCase);

    const search = screen.getByRole("textbox", { name: "搜索测试用例" });
    await user.type(search, "不存在");
    expect(screen.getByText("没有匹配的用例")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(search).toHaveValue("");
    expect(screen.getByText("登录成功")).toBeInTheDocument();
    expect(screen.getByText("未授权访问")).toBeInTheDocument();

    await user.type(search, "登录");
    expect(screen.queryByText("未授权访问")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "清空搜索" }));
    expect(search).toHaveValue("");
    expect(screen.getByText("未授权访问")).toBeInTheDocument();
  });

  it("没有用例时展示引导按钮并可添加当前请求", async () => {
    const user = userEvent.setup();
    const props = setup({ cases: [] });

    expect(screen.getByText("还没有测试用例，可以从当前 API 请求添加。")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "添加当前请求为用例" }));
    expect(props.onAdd).toHaveBeenCalledTimes(1);
  });

  it("删除用例前弹出确认框", async () => {
    const user = userEvent.setup();
    const props = setup();

    await user.click(screen.getByRole("button", { name: "删除 登录成功" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("确认删除用例「登录成功」？删除后无法恢复。")).toBeInTheDocument();
    expect(props.onDelete).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(props.onDelete).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "删除 登录成功" }));
    const confirmDialog = await screen.findByRole("dialog");
    await user.click(within(confirmDialog).getByRole("button", { name: "删除用例" }));
    expect(props.onDelete).toHaveBeenCalledWith("c1");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("编辑弹窗可保存修改或打开请求", async () => {
    const user = userEvent.setup();
    const props = setup();

    await user.click(screen.getByRole("button", { name: "编辑 登录成功" }));
    let dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("断言")).toBeInTheDocument();
    const nameInput = within(dialog).getByDisplayValue("登录成功");
    await user.clear(nameInput);
    await user.type(nameInput, "登录成功 2");
    await user.click(within(dialog).getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(props.onUpdate).toHaveBeenCalledWith(expect.objectContaining({ id: "c1", name: "登录成功 2" })));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    await user.click(screen.getByRole("button", { name: "编辑 登录成功" }));
    dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "打开请求" }));
    expect(props.onOpen).toHaveBeenCalledWith(loginCase);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("删除报告和清空历史前需要确认", async () => {
    const user = userEvent.setup();
    const props = setup();

    await user.click(screen.getByRole("button", { name: "测试报告" }));
    expect(screen.getByText(/完成 1\/1/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /删除报告/ }));
    let dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "删除报告" }));
    expect(props.onDeleteReport).toHaveBeenCalledWith("r1");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /清空历史/ }));
    dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("确认清空全部 1 份测试报告？此操作无法撤销。")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "清空历史" }));
    expect(props.onClearReports).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
