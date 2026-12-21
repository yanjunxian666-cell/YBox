import { expect, it } from "vitest";
import { recentContext } from "./context";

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
