import { describe, expect, it } from "vitest";
import { formatResponseJson, tokenizeJson } from "./request-response";

describe("response JSON highlighting", () => {
  it("tokenizes formatted JSON while preserving the original text", () => {
    const formatted = formatResponseJson('{"code":200,"message":"操作成功","ok":true,"items":[1,null]}');
    expect(formatted).toBeDefined();
    const tokens = tokenizeJson(formatted!);
    expect(tokens.map(({ text }) => text).join("")).toBe(formatted);
    expect(tokens.find(({ text }) => text === '"code"')?.kind).toBe("key");
    expect(tokens.find(({ text }) => text === '"操作成功"')?.kind).toBe("string");
    expect(tokens.find(({ text }) => text === "200")?.kind).toBe("number");
    expect(tokens.find(({ text }) => text === "true")?.kind).toBe("literal");
    expect(tokens.find(({ text }) => text === "null")?.kind).toBe("literal");
    expect(tokens.find(({ text }) => text === ":")?.kind).toBe("punctuation");
  });
});
