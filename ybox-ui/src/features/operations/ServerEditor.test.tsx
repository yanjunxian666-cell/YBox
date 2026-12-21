import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ServerEditor } from "./ServerEditor";
import { ops } from "./operations-api";
import { createProfile, normalizeProfile, supportsFiles } from "./profiles";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("server profiles", () => {
  it("keeps system authentication on legacy connections and separates protocols", () => {
    const legacy = normalizeProfile({ id: "a", host: "localhost", name: "demo", port: 22, username: "user" });
    expect(legacy.auth).toBe("auto");
    expect(supportsFiles(legacy)).toBe(true);
    for (const key of ["telnet", "rdp", "serial", "tunnel"] as const)
      expect(supportsFiles(createProfile(key))).toBe(false);
    expect(supportsFiles({ ...legacy, pure: true })).toBe(false);
  });
  it("tests without saving and passes only a credential reference to persistence", async () => {
    const prepare = vi.spyOn(ops, "prepare").mockResolvedValueOnce("ok").mockResolvedValueOnce("reference");
    const save = vi.fn();
    const user = userEvent.setup();
    render(
      <ServerEditor
        draft={{ ...createProfile("ssh"), name: "A", host: "localhost" }}
        onClose={vi.fn()}
        onSave={save}
      />,
    );
    fireEvent.change(screen.getByLabelText("密码", { selector: "input" }), {
      target: { value: "sample-password" },
    });
    await user.click(screen.getByText("代理"));
    expect((screen.getByLabelText("Host") as HTMLInputElement).matches(":disabled")).toBe(true);
    await user.selectOptions(screen.getByLabelText("代理方式"), "http");
    await user.type(screen.getByLabelText("账号"), "test");
    await user.click(screen.getByText("环境变量"));
    await user.click(screen.getByText("添加环境变量"));
    await user.type(screen.getByLabelText("变量名"), "LANG");
    await user.click(screen.getByText("隧道"));
    fireEvent.contextMenu(screen.getByText("右键空白处添加隧道"));
    await user.click(screen.getByLabelText("删除隧道"));
    await user.click(screen.getByText("测试连接"));
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ proxy: "http" }),
      expect.objectContaining({ password: "sample-password" }),
      true,
    );
    expect(save).not.toHaveBeenCalled();
    await user.click(screen.getByText("保存"));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0]).toMatchObject({
      credential: "reference",
      hasPassword: true,
      variables: [{ name: "LANG", value: "" }],
      forwards: [],
    });
    expect(JSON.stringify(save.mock.calls)).not.toContain("sample-password");
  });
});
