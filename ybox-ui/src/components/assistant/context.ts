import type { ChatMessage } from "./assistant-api";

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
