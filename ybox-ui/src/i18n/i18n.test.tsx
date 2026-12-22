import { afterEach, describe, expect, it } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SettingsPage } from "@/pages/SettingsPage";
import { useWorkspace } from "@/stores/workspace";
import { translateText, useI18nDom } from "./index";

function DomHarness() {
  useI18nDom();
  const language = useWorkspace((state) => state.language);
  const setLanguage = useWorkspace((state) => state.setLanguage);
  return (
    <div>
      <button type="button" onClick={() => setLanguage(language === "en" ? "zh" : "en")}>toggle</button>
      <span>保存</span>
      <span>{`已连接 2`}</span>
      <input aria-label="搜索连接" placeholder="搜索连接" title="刷新" />
      <pre>保存</pre>
    </div>
  );
}

afterEach(() => {
  useWorkspace.setState({ language: "zh" });
});

describe("i18n", () => {
  it("translates exact labels and dynamic patterns", () => {
    expect(translateText("保存", "en")).toBe("Save");
    expect(translateText("已连接 2", "en")).toBe("2 connected");
    expect(translateText("新建 MySQL 连接", "en")).toBe("New MySQL connection");
    expect(translateText(" 取消 ", "en")).toBe(" Cancel ");
    expect(translateText("保存", "zh")).toBe("保存");
  });

  it("translates rendered text and attributes, skips code, and restores on switch back", async () => {
    render(<DomHarness />);
    const toggle = screen.getByRole("button", { name: "toggle" });
    await userEvent.click(toggle);
    await waitFor(() => expect(screen.getByText("Save")).toBeInTheDocument());
    expect(screen.getByText("2 connected")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("Search connections")).toBeInTheDocument();
    expect(screen.getByTitle("Refresh")).toBeInTheDocument();
    expect(screen.getByLabelText("Search connections")).toBeInTheDocument();
    expect(screen.getByText("保存", { selector: "pre" })).toBeInTheDocument();

    await userEvent.click(toggle);
    await waitFor(() => expect(useWorkspace.getState().language).toBe("zh"));
    expect(screen.getAllByText("保存").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("已连接 2")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("搜索连接")).toBeInTheDocument();
  });

  it("lets Settings choose the interface language", async () => {
    useWorkspace.setState({ language: "zh" });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <SettingsPage category="desktop" onCategoryChange={() => undefined} />
      </QueryClientProvider>,
    );
    const select = screen.getByLabelText("界面语言");
    expect(select).toHaveValue("zh");
    await act(async () => {
      await userEvent.selectOptions(select, "en");
    });
    expect(useWorkspace.getState().language).toBe("en");
    expect(select).toHaveValue("en");
  });
});
