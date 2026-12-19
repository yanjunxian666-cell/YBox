import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import EmbeddedTerminal from "./EmbeddedTerminal";
import { terminal } from "./operations-api";
import { createProfile } from "./profiles";

const emulator = vi.hoisted(() => ({ input: (_data: string) => {}, dispose: vi.fn() }));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    options = {};
    cols = 80;
    rows = 24;
    open() {}
    focus() {}
    loadAddon() {}
    onResize() {}
    onSelectionChange() {}
    attachCustomKeyEventHandler() {}
    onData(cb: (text: string) => void) {
      emulator.input = cb;
    }
    dispose() {
      emulator.dispose();
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {}
  },
}));
const tab = {
  id: "tab",
  endpoint: { ...createProfile("ssh"), host: "localhost" },
  mode: "terminal" as const,
  record: false,
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function setup() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(terminal, "open").mockResolvedValue();
  vi.spyOn(terminal, "input").mockResolvedValue();
  vi.spyOn(terminal, "close").mockResolvedValue();
  vi.spyOn(terminal, "read").mockImplementation(() => new Promise(() => {}));
  return render(
    <StrictMode>
      <EmbeddedTerminal tab={tab} active onRestart={vi.fn()} />
    </StrictMode>,
  );
}
it("starts once, preserves input order and closes the correct session", async () => {
  const page = setup();
  await screen.findByText(/运行中/);
  expect(terminal.open).toHaveBeenCalledOnce();
  const id = vi.mocked(terminal.open).mock.calls[0][0];
  emulator.input("中文");
  emulator.input("\r");
  await waitFor(() => expect(terminal.input).toHaveBeenCalledTimes(2));
  expect(vi.mocked(terminal.input).mock.calls).toEqual([
    [id, "中文"],
    [id, "\r"],
  ]);
  fireEvent.click(screen.getByText("断开"));
  expect(terminal.close).toHaveBeenCalledWith(id);
  expect(screen.getByText("重新连接")).toBeInTheDocument();
  page.unmount();
  expect(terminal.close).toHaveBeenCalledOnce();
});
it("releases a session on unmount while waiting for output", async () => {
  const page = setup();
  await waitFor(() => expect(terminal.read).toHaveBeenCalledOnce());
  page.unmount();
  expect(terminal.close).toHaveBeenCalledWith(vi.mocked(terminal.open).mock.calls[0][0]);
});
