const MAJOR_CLAUSES = new Set([
  "SELECT",
  "FROM",
  "WHERE",
  "GROUP",
  "HAVING",
  "ORDER",
  "LIMIT",
  "OFFSET",
  "UNION",
  "INSERT",
  "UPDATE",
  "DELETE",
  "VALUES",
  "RETURNING",
]);

const KEYWORDS = new Set([
  ...MAJOR_CLAUSES,
  "ALL",
  "AND",
  "AS",
  "ASC",
  "BETWEEN",
  "BY",
  "CASE",
  "CAST",
  "CREATE",
  "CROSS",
  "DESC",
  "DISTINCT",
  "ELSE",
  "END",
  "EXISTS",
  "FALSE",
  "FULL",
  "IN",
  "INNER",
  "IS",
  "JOIN",
  "LEFT",
  "LIKE",
  "NOT",
  "NULL",
  "ON",
  "OR",
  "OUTER",
  "RIGHT",
  "SET",
  "THEN",
  "TRUE",
  "WHEN",
  "WITH",
  "ALTER",
  "DROP",
  "TABLE",
  "INDEX",
  "VIEW",
  "TRUNCATE",
  "INTO",
]);

const UNSAFE_STATEMENT =
  /^\s*(?:INSERT|UPDATE|DELETE|REPLACE|MERGE|CREATE|ALTER|DROP|TRUNCATE|RENAME|GRANT|REVOKE|COMMENT|ATTACH|DETACH|REINDEX|VACUUM)\b/i;

export function splitSqlStatements(sql: string, dialect?: string): string[] {
  const statements: string[] = [];
  const postgres = dialect === "postgres";
  const dollarTag = /\$(?:[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF]*)?\$/y;
  const identifierCharacter = /[A-Za-z0-9_$\u0080-\uFFFF]/;
  let current = "";
  let quote = "";
  let backslashEscapes = false;
  let lineComment = false;
  let blockDepth = 0;
  let hasStatement = false;

  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index];
    const next = sql[index + 1];

    if (lineComment) {
      current += character;
      if (character === "\n") lineComment = false;
      continue;
    }

    if (blockDepth) {
      current += character;
      if (character === "*" && next === "/") {
        current += next;
        index += 1;
        blockDepth -= 1;
      } else if (postgres && character === "/" && next === "*") {
        current += next;
        index += 1;
        blockDepth += 1;
      }
      continue;
    }

    if (quote) {
      current += character;
      if (character === quote) {
        if (next === quote) {
          current += next;
          index += 1;
        } else {
          quote = "";
        }
      } else if (character === "\\" && next && backslashEscapes) {
        current += next;
        index += 1;
      }
      continue;
    }

    if (character === "'" || character === '"' || character === "`") {
      quote = character;
      backslashEscapes = postgres
        ? character === "'" && /[eE]/.test(sql[index - 1] ?? "") && !identifierCharacter.test(sql[index - 2] ?? "")
        : character !== "`";
      current += character;
      hasStatement = true;
      continue;
    }

    if (postgres && character === "$" && !identifierCharacter.test(sql[index - 1] ?? "")) {
      dollarTag.lastIndex = index;
      const tag = dollarTag.exec(sql)?.[0];
      if (tag) {
        const closingIndex = sql.indexOf(tag, index + tag.length);
        const end = closingIndex < 0 ? sql.length : closingIndex + tag.length;
        current += sql.slice(index, end);
        index = end - 1;
        hasStatement = true;
        continue;
      }
    }

    if (character === "-" && next === "-") {
      lineComment = true;
      current += character + next;
      index += 1;
      continue;
    }

    if (character === "/" && next === "*") {
      blockDepth = 1;
      current += character + next;
      index += 1;
      continue;
    }

    if (character === ";") {
      if (hasStatement) statements.push(current.trim());
      current = "";
      hasStatement = false;
      continue;
    }

    current += character;
    if (character.trim()) hasStatement = true;
  }

  if (hasStatement) statements.push(current.trim());
  return statements;
}

export function isUnsafeSql(sql: string, dialect?: string): boolean {
  return splitSqlStatements(sql, dialect).some((statement) => {
    const normalized = statement
      .replace(/^\s*(?:(?:--[^\n]*(?:\n|$))|(?:# [^\n]*(?:\n|$))|(?:#\n)|(?:\/\*[\s\S]*?\*\/))+\s*/i, "")
      .trim();
    return UNSAFE_STATEMENT.test(normalized)
      || (/^(?:WITH|EXPLAIN)\b/i.test(normalized) && /\b(?:INSERT|UPDATE|DELETE|MERGE|INTO)\b/i.test(normalized))
      || (/^SELECT\b/i.test(normalized) && /\bINTO\b/i.test(normalized));
  });
}

export function statementLabel(sql: string): string {
  const normalized = sql
    .replace(/^\s*(?:(?:--[^\n]*(?:\n|$))|(?:\/\*[\s\S]*?\*\/))+\s*/i, "")
    .trim();
  const match = normalized.match(/^([A-Za-z]+)/);
  return match?.[1]?.toUpperCase() || "SQL";
}

export function formatSql(sql: string): string {
  const tokenPattern =
    /('(?:''|[^'])*'|"(?:\"\"|[^"])*"|`(?:``|[^`])*`|--[^\n]*|\/\*[\s\S]*?\*\/|[A-Za-z_][A-Za-z0-9_$]*|\s+|.)/g;
  const tokens = sql.match(tokenPattern) ?? [];
  let output = "";
  let depth = 0;
  let atLineStart = true;

  const append = (text: string) => {
    if (!text) return;
    if (atLineStart && text.trim()) {
      output += "  ".repeat(Math.max(0, depth));
      atLineStart = false;
    }
    output += text;
  };

  const newline = () => {
    output = output.replace(/[ \t]+$/, "");
    if (!output.endsWith("\n")) output += "\n";
    atLineStart = true;
  };

  for (const token of tokens) {
    if (/^\s+$/.test(token)) {
      if (token.includes("\n")) newline();
      else if (!atLineStart) output += " ";
      continue;
    }

    if (token.startsWith("--") || token.startsWith("/*")) {
      if (!atLineStart) newline();
      append(token);
      newline();
      continue;
    }

    if (/^[A-Za-z_]/.test(token)) {
      const keyword = token.toUpperCase();
      if (MAJOR_CLAUSES.has(keyword)) {
        const startsBlock = keyword === "SELECT" || keyword === "FROM" || keyword === "WHERE" || keyword === "VALUES";
        if (startsBlock) depth = Math.max(0, depth - 1);
        newline();
        append(keyword);
        if (startsBlock) depth += 1;
        else depth = Math.max(0, depth - 1);
      } else if (keyword === "AND" || keyword === "OR" || keyword === "JOIN" || keyword.endsWith("JOIN")) {
        newline();
        append(keyword);
      } else if (keyword === "BY") {
        append(keyword);
        output += " ";
      } else {
        append(KEYWORDS.has(keyword) ? keyword : token);
      }
      continue;
    }

    if (token === ",") {
      output = output.replace(/[ \t]+$/, "");
      append(",");
      newline();
      continue;
    }

    if (token === "(") depth += 1;
    if (token === ")") depth = Math.max(0, depth - 1);
    append(token);
  }

  return output.trim();
}

