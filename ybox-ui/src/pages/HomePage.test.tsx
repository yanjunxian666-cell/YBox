import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { HomePage } from "./HomePage";

vi.mock("../components/home/HomeDashboard", () => ({
  HomeDashboard: () => <div>首页仪表盘</div>,
}));

vi.mock("../services/tauri", () => ({
  isTauri: () => false,
  api: {
    listConnections: vi.fn(async () => []),
    listSessions: vi.fn(async () => []),
  },
}));

function renderHome() {
  const onNewConnection = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <HomePage
        onNewConnection={onNewConnection}
        onEditConnection={vi.fn()}
        onOpenConnection={vi.fn()}
        onOpenRecentTable={vi.fn()}
        onOpenSqlEntry={vi.fn()}
        onNewQuery={vi.fn()}
        onOpenTesting={vi.fn()}
        onOpenOperations={vi.fn()}
        onOpenToolbox={vi.fn()}
      />
    </QueryClientProvider>,
  );
  return { onNewConnection };
}

describe("HomePage", () => {
  it("同时展示连接列表和首页仪表盘", () => {
    renderHome();

    expect(screen.getByRole("heading", { name: "我的连接" })).toBeInTheDocument();
    expect(screen.getByText("首页仪表盘")).toBeInTheDocument();
  });

  it("点击新建按钮时触发新建连接", async () => {
    const user = userEvent.setup();
    const { onNewConnection } = renderHome();

    await user.click(screen.getByRole("button", { name: /新建/ }));
    expect(onNewConnection).toHaveBeenCalledTimes(1);
  });
});
