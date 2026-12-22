import type { AgentHistoryMessage } from "./agent";
import type { ChatMessage } from "./assistant-api";

const AGENT_HISTORY_CHARS = 4_000;
const AGENT_HISTORY_ENTRY_CHARS = 1_000;
const AGENT_HISTORY_MESSAGES = 10;

function clipEntry(text: string, limit: number) {
  if (text.length <= limit) return text;
  let end = Math.max(1, limit);
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end) + "…";
}

// Recent completed turns for Agent follow-ups; traces and reasoning are never included.
export function recentAgentHistory(messages: ChatMessage[]): AgentHistoryMessage[] {
  const selected: AgentHistoryMessage[] = [];
  let used = 0;
  for (let index = messages.length - 1; index >= 0 && selected.length < AGENT_HISTORY_MESSAGES; index -= 1) {
    const message = messages[index];
    const content = clipEntry(message.content.trim(), AGENT_HISTORY_ENTRY_CHARS);
    if (!content) continue;
    const cost = content.length + 16;
    if (selected.length && used + cost > AGENT_HISTORY_CHARS) break;
    selected.push({ role: message.role === "assistant" ? "assistant" : "user", content });
    used += cost;
  }
  return selected.reverse();
}

// The backend reserves one of 32 slots for its system instructions.
export function recentContext(messages: ChatMessage[]) {
  if (messages.length <= 1) return messages;
  const encoder = new TextEncoder();
  const latest = messages.length - 1;
  let remaining = 120_000 - encoder.encode(messages[latest].content).length;
  const turns: number[] = [];
  function include(index: number) {
    if (index < 0 || index + 1 >= messages.length) return;
    const question = messages[index].content;
    const answer = messages[index + 1].content;
    if (question.length + answer.length > remaining) return;
    const bytes = encoder.encode(question).length + encoder.encode(answer).length;
    if (bytes > remaining) return;
    remaining -= bytes;
    turns.push(index);
  }
  // Prioritize the immediate follow-up, then the original goal. Skip oversized turns.
  include(latest - 2);
  if (latest > 2) include(0);
  for (let i = latest - 4; i > 0 && turns.length < 15; i -= 2) include(i);
  return turns.sort((a, b) => a - b)
    .flatMap((i) => [messages[i], messages[i + 1]])
    .concat(messages[latest]);
}
