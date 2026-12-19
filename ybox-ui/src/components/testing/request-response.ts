const maxFormattedLength = 2 * 1024 * 1024;
const maxFormattedDepth = 100;

export function formatResponseJson(source: string): string | undefined {
  const input = source.trim();
  if (input[0] !== "{" && input[0] !== "[") return undefined;

  try {
    JSON.parse(input);
  } catch {
    return undefined;
  }

  // Keep the original tokens so that numeric precision, key order and escapes survive formatting.
  const tokens = input.match(/"(?:[^"\\]|\\.)*"|[{}\[\],:]|[^\s"{}\[\],:]+/g);
  if (!tokens) return undefined;

  const parts: string[] = [];
  let depth = 0;
  let length = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    let part = token;
    if (token === "{" || token === "[") {
      depth += 1;
      if (depth > maxFormattedDepth) return undefined;
      if (tokens[index + 1] !== "}" && tokens[index + 1] !== "]") part += `\n${"  ".repeat(depth)}`;
    } else if (token === "}" || token === "]") {
      depth -= 1;
      if (tokens[index - 1] !== "{" && tokens[index - 1] !== "[") part = `\n${"  ".repeat(depth)}${token}`;
    } else if (token === ",") {
      part = `,\n${"  ".repeat(depth)}`;
    } else if (token === ":") {
      part = ": ";
    }
    length += part.length;
    if (length > maxFormattedLength) return undefined;
    parts.push(part);
  }
  return parts.join("");
}

export type JsonTokenKind = "key" | "string" | "number" | "literal" | "punctuation" | "plain";

export interface JsonToken {
  text: string;
  kind: JsonTokenKind;
}

export function tokenizeJson(source: string): JsonToken[] {
  const tokens: JsonToken[] = [];
  const pattern = /"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\b(?:true|false|null)\b|[{}[\],:]/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source))) {
    if (match.index > lastIndex) tokens.push({ text: source.slice(lastIndex, match.index), kind: "plain" });
    const text = match[0];
    let kind: JsonTokenKind;
    if (text.startsWith("\"")) {
      kind = /^\s*:/.test(source.slice(pattern.lastIndex)) ? "key" : "string";
    } else if (/^[{}[\],:]$/.test(text)) {
      kind = "punctuation";
    } else if (/^-?\d/.test(text)) {
      kind = "number";
    } else {
      kind = "literal";
    }
    tokens.push({ text, kind });
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < source.length) tokens.push({ text: source.slice(lastIndex), kind: "plain" });
  return tokens;
}

export function findResponseMatches(content: string, term: string): number[] {
  if (!term) return [];

  const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  const matches: number[] = [];
  let match = pattern.exec(content);
  while (match) {
    matches.push(match.index);
    match = pattern.exec(content);
  }
  return matches;
}
