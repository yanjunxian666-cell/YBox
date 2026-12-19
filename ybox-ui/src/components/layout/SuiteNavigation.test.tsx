import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { SuiteNavigation } from "./SuiteNavigation";

describe("SuiteNavigation", () => {
  it("在测试与工具箱之间展示 Docker容器管理", () => {
    render(
      <SuiteNavigation
        position="side"
        section="home"
        onChange={vi.fn()}
        assistantOpen={false}
        onToggleAssistant={vi.fn()}
        collapsed={false}
        onToggleCollapsed={vi.fn()}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "应用导航" });
    const labels = within(nav)
      .getAllByRole("button")
      .map((button) => button.textContent?.trim() ?? "");
    const testing = labels.indexOf("测试");
    const docker = labels.indexOf("Docker容器管理");
    const toolbox = labels.indexOf("工具箱");
    expect(testing).toBeGreaterThanOrEqual(0);
    expect(docker).toBe(testing + 1);
    expect(toolbox).toBe(docker + 1);
  });

  it("点击 Docker容器管理 触发页面切换", async () => {
    const onChange = vi.fn();
    render(
      <SuiteNavigation
        position="side"
        section="testing"
        onChange={onChange}
        assistantOpen={false}
        onToggleAssistant={vi.fn()}
        collapsed={false}
        onToggleCollapsed={vi.fn()}
      />,
    );
    screen.getByRole("button", { name: "Docker容器管理" }).click();
    expect(onChange).toHaveBeenCalledWith("docker");
  });
});
