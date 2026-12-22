import { describe, expect, it } from "vitest";
import { errorMessage } from "./utils";

describe("errorMessage", () => {
  it("explains common Windows network error codes while keeping the raw detail", () => {
    const message = errorMessage(new Error("无法连接端口 23750：由于目标计算机积极拒绝，无法连接。（os error 10061）"));
    expect(message).toContain("连接被拒绝：目标端口未监听或服务未启动");
    expect(message).toContain("os error 10061");
    expect(errorMessage(new Error("getaddrinfo failed: No such host is known."))).toContain("无法解析主机名");
  });

  it("keeps other errors unchanged", () => {
    expect(errorMessage(new Error("请求超时"))).toBe("请求超时");
    expect(errorMessage("普通字符串错误")).toBe("普通字符串错误");
  });
});
