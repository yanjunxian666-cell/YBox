import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { RequestDetails, RequestStrip } from "./RequestEditor";
import { newDraft, type RequestDraft } from "./http-client";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

function Harness({ initial }: { initial?: Partial<RequestDraft> }) {
  const [draft, setDraft] = useState<RequestDraft>({ ...newDraft(), url: "https://example.org", ...initial });
  return (
    <>
      <output data-testid="draft-url">{draft.url}</output>
      <RequestDetails draft={draft} update={(patch) => setDraft((current) => ({ ...current, ...patch }))} />
    </>
  );
}

describe("RequestDetails", () => {
  it("在最后一行输入时自动追加空行，并支持 Enter 在行列间移动", async () => {
    const user = userEvent.setup();
    render(<Harness />);

    const firstKey = screen.getByRole("textbox", { name: "第 1 项键" });
    await user.type(firstKey, "a");
    expect(screen.getByRole("textbox", { name: "第 2 项键" })).toBeInTheDocument();

    await user.type(screen.getByRole("textbox", { name: "第 1 项值" }), "1");
    await user.keyboard("{Enter}");
    expect(screen.getByRole("textbox", { name: "第 2 项键" })).toHaveFocus();

    await user.keyboard("b");
    expect(screen.getByRole("textbox", { name: "第 3 项键" })).toBeInTheDocument();
    await user.type(screen.getByRole("textbox", { name: "第 2 项值" }), "2");
    await user.keyboard("{Enter}");
    expect(screen.getByRole("textbox", { name: "第 3 项键" })).toHaveFocus();
  });

  it("粘贴多行键值文本时自动拆分为多行字段", () => {
    render(<Harness />);
    const firstKey = screen.getByRole("textbox", { name: "第 1 项键" });
    fireEvent.paste(firstKey, { clipboardData: { getData: () => "a=1&b=2&c=3" } });

    expect(screen.getByRole("textbox", { name: "第 1 项键" })).toHaveValue("a");
    expect(screen.getByRole("textbox", { name: "第 1 项值" })).toHaveValue("1");
    expect(screen.getByRole("textbox", { name: "第 2 项键" })).toHaveValue("b");
    expect(screen.getByRole("textbox", { name: "第 2 项值" })).toHaveValue("2");
    expect(screen.getByRole("textbox", { name: "第 3 项键" })).toHaveValue("c");
    expect(screen.getByRole("textbox", { name: "第 3 项值" })).toHaveValue("3");
    expect(screen.getByRole("textbox", { name: "第 4 项键" })).toHaveValue("");
  });

  it("支持格式化 JSON 请求体", async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ bodyType: "json", body: '{"a":1}' }} />);

    await user.click(screen.getByRole("button", { name: "请求体" }));
    await user.click(screen.getByRole("button", { name: "格式化 JSON" }));
    expect(screen.getByRole("textbox", { name: "请求体" })).toHaveValue('{\n  "a": 1\n}');
  });

  it("可将 URL 查询参数一键导入参数列表", async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ url: "https://example.org/search?q=hello&page=2#top" }} />);

    expect(screen.getByText("URL 中包含 2 个查询参数")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "导入到参数列表" }));
    expect(screen.getByTestId("draft-url")).toHaveTextContent("https://example.org/search#top");
    expect(screen.getByRole("textbox", { name: "第 1 项键" })).toHaveValue("q");
    expect(screen.getByRole("textbox", { name: "第 1 项值" })).toHaveValue("hello");
    expect(screen.getByRole("textbox", { name: "第 2 项键" })).toHaveValue("page");
    expect(screen.getByRole("textbox", { name: "第 2 项值" })).toHaveValue("2");
    expect(screen.queryByText(/URL 中包含/)).not.toBeInTheDocument();
  });

  it("请求标签在未命名时显示 URL，并支持鼠标中键关闭", () => {
    const onOpen = vi.fn();
    const onClose = vi.fn();
    const onAdd = vi.fn();
    render(
      <RequestStrip
        drafts={[{ ...newDraft(), id: "d1", url: "https://api.example.com/users" }]}
        activeId="d1"
        loadingId={null}
        onOpen={onOpen}
        onClose={onClose}
        onAdd={onAdd}
      />,
    );
    const tab = screen.getByRole("button", { name: "GETapi.example.com/users" });
    expect(tab).toHaveAttribute("aria-current", "page");
    fireEvent(tab, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    expect(onClose).toHaveBeenCalledWith("d1");
  });
});
