import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { MonitorWorkspace } from "./OperationPanes";
import { writeMonitors } from "./saved-records";
import { resetAppStorageForTests } from "@/services/app-storage";

vi.mock("@/services/tauri", () => ({ isTauri: () => false }));

beforeEach(() => {
  localStorage.clear();
  resetAppStorageForTests();
});

it("shows a monitor added from another page", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MonitorWorkspace />
    </QueryClientProvider>,
  );
  expect(screen.getByText("添加地址后可检查 HTTP 状态和响应耗时")).toBeInTheDocument();

  await writeMonitors([{ id: "m1", url: "https://example.com/", allowPrivate: false }]);

  expect(await screen.findByText("https://example.com/")).toBeInTheDocument();
});
