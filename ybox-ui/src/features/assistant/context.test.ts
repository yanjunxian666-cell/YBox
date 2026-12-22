import { expect, it } from "vitest";
import { recentAgentHistory, recentContext } from "./context";

function conversation(length: number) {
  return Array.from({ length }, (_, i) => ({
    role: i % 2 ? "assistant" as const : "user" as const,
    content: String(i),
  }));
}

it("keeps the opening goal and recent complete turns in order", () => {
  const messages = conversation(41);
  expect(recentContext(messages)).toEqual([...messages.slice(0, 2), ...messages.slice(-29)]);
});

it("skips a large UTF-8 reply together with its question", () => {
  const messages = conversation(7);
  messages[3].content = "数".repeat(40_000);
  expect(recentContext(messages)).toEqual([...messages.slice(0, 2), ...messages.slice(4)]);
});

it("prioritizes the immediate follow-up over a large first turn", () => {
  const messages = conversation(5);
  messages[1].content = "x".repeat(119_997);
  expect(recentContext(messages)).toEqual(messages.slice(2));
});

it("ignores turns that fall before the start of the history", () => {
  const messages = conversation(2);
  expect(recentContext(messages)).toEqual(messages.slice(-1));
});

it("keeps recent agent follow-up text without reasoning or traces", () => {
  const messages = [
    { role: "user" as const, content: "  查一下订单  " },
    { role: "assistant" as const, content: "共有 3 条订单", reasoning: "内部推理", trace: ["SQL · select count(*)"] },
    { role: "user" as const, content: "再按日期汇总" },
    { role: "assistant" as const, content: "汇总完成" },
  ];
  expect(recentAgentHistory(messages)).toEqual([
    { role: "user", content: "查一下订单" },
    { role: "assistant", content: "共有 3 条订单" },
    { role: "user", content: "再按日期汇总" },
    { role: "assistant", content: "汇总完成" },
  ]);
});

it("bounds long agent follow-up history and prioritizes the latest turns", () => {
  const messages = Array.from({ length: 12 }, (_, index) => ({
    role: index % 2 ? "assistant" as const : "user" as const,
    content: `第${index}条：${"长".repeat(1500)}`,
  }));
  const history = recentAgentHistory(messages);
  expect(history.length).toBeGreaterThan(0);
  expect(history.length).toBeLessThanOrEqual(10);
  expect(history[history.length - 1].content.startsWith("第11条：")).toBe(true);
  for (const item of history) expect(item.content.length).toBeLessThanOrEqual(1001);
  expect(history.reduce((total, item) => total + item.content.length, 0)).toBeLessThanOrEqual(4_000);
  expect(history.some((item) => item.content.startsWith("第0条："))).toBe(false);
});
