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

const READ_HEADS = /^(?:SELECT|SHOW|DESCRIBE|DESC|EXPLAIN|WITH|VALUES)\b/i;
const DML_WORDS = /\b(?:INSERT|UPDATE|DELETE|MERGE|INTO)\b/i;

export function splitSqlStatements(sql: string, dialect?: string): string[] {
  const statements: string[] = [];
  const postgres = dialect === "postgres";
  const mysql = dialect === "mysql" || dialect === "mariadb";
  const dollarTag = /\$(?:[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF]*)?\$/y;
  const identifierCharacter = /[A-Za-z0-9_$\u0080-\uFFFF]/;
  let current = "";
  let quote = "";
  let backslashEscapes = false;
  let lineComment = false;
  let blockDepth = 0;
  let hasStatement = false;
  let delimiter = ";";
  let routine = false;
  let beginDepth = 0;
  let word = "";

  const flushWord = () => {
    if (!word) return;
    if (mysql) {
      const upper = word.toUpperCase();
      if (!routine && ["PROCEDURE", "FUNCTION", "TRIGGER", "EVENT"].includes(upper) && /^\s*CREATE\b/i.test(current)) {
        routine = true;
      }
      if (routine) {
        if (upper === "BEGIN") beginDepth += 1;
        else if (upper === "END" && beginDepth > 0) beginDepth -= 1;
      }
    }
    word = "";
  };
  const resetStatement = () => {
    current = "";
    hasStatement = false;
    routine = false;
    beginDepth = 0;
    word = "";
  };

  for (let index = 0; index < sql.length; index += 1) {
    const character = sql[index];
    const next = sql[index + 1];

    if (mysql && !quote && !lineComment && !blockDepth && current.trim() === "" && (index === 0 || sql[index - 1] === "\n")) {
      const directive = /^DELIMITER[ \t]+(\S+)[ \t]*(?:\r?\n|$)/i.exec(sql.slice(index));
      if (directive) {
        flushWord();
        delimiter = directive[1];
        index += directive[0].length - 1;
        continue;
      }
    }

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

    if (mysql) {
      if (/[A-Za-z0-9_]/.test(character)) word += character;
      else flushWord();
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

    if (mysql && character === "#") {
      lineComment = true;
      current += character;
      continue;
    }

    if (character === "/" && next === "*") {
      blockDepth = 1;
      current += character + next;
      index += 1;
      continue;
    }

    if (sql.startsWith(delimiter, index)) {
      flushWord();
      if (hasStatement && (!mysql || beginDepth === 0)) {
        statements.push(current.trim());
        resetStatement();
        index += delimiter.length - 1;
        continue;
      }
      if (mysql && beginDepth > 0) {
        current += sql.slice(index, index + delimiter.length);
        index += delimiter.length - 1;
        continue;
      }
      resetStatement();
      index += delimiter.length - 1;
      continue;
    }

    current += character;
    if (character.trim()) hasStatement = true;
  }

  flushWord();
  if (hasStatement) statements.push(current.trim());
  return statements;
}

export type SqlStatementCategory = "read" | "insert" | "update" | "delete" | "structural";

export interface SqlConfirmPreferences {
  query: boolean;
  insert: boolean;
  update: boolean;
  delete: boolean;
}

export function stripLeadingComments(statement: string) {
  return statement
    .replace(/^\s*(?:(?:--[^\n]*(?:\n|$))|(?:#[^\n]*(?:\n|$))|(?:\/\*[\s\S]*?\*\/))+\s*/i, "")
    .trim();
}

function stripSqlLiterals(statement: string): string {
  let result = "";
  let quote = "";
  for (let index = 0; index < statement.length; index += 1) {
    const character = statement[index];
    const next = statement[index + 1];
    if (quote) {
      if (character === quote) {
        if (next === quote) {
          index += 1;
        } else {
          quote = "";
        }
      } else if (character === "\\" && quote !== "`" && next) {
        index += 1;
      }
      continue;
    }
    if (character === "'" || character === '"' || character === "`") {
      quote = character;
      result += " ";
      continue;
    }
    if (character === "-" && next === "-") {
      while (index < statement.length && statement[index] !== "\n") index += 1;
      result += " ";
      continue;
    }
    if (character === "#") {
      while (index < statement.length && statement[index] !== "\n") index += 1;
      result += " ";
      continue;
    }
    if (character === "/" && next === "*") {
      index += 2;
      while (index < statement.length && !(statement[index] === "*" && statement[index + 1] === "/")) index += 1;
      index += 1;
      result += " ";
      continue;
    }
    result += character;
  }
  return result;
}

export function sqlStatementCategory(statement: string): SqlStatementCategory {
  const normalized = stripLeadingComments(statement);
  if (/^(?:INSERT|REPLACE)\b/i.test(normalized)) return "insert";
  if (/^UPDATE\b/i.test(normalized)) return "update";
  if (/^DELETE\b/i.test(normalized)) return "delete";
  if (/^(?:SELECT|WITH|EXPLAIN)\b/i.test(normalized) && DML_WORDS.test(stripSqlLiterals(normalized))) return "structural";
  if (READ_HEADS.test(normalized)) return "read";
  return "structural";
}

export function isUnsafeSql(sql: string, dialect?: string): boolean {
  return splitSqlStatements(sql, dialect).some((statement) => sqlStatementCategory(statement) !== "read");
}

function statementCategories(sql: string, dialect?: string) {
  return splitSqlStatements(sql, dialect).map(sqlStatementCategory);
}

export function requiresManualSqlConfirmation(
  sql: string,
  dialect: string | undefined,
  preferences: Pick<SqlConfirmPreferences, "insert" | "update" | "delete">,
): boolean {
  const categories = statementCategories(sql, dialect);
  if (!categories.length) return false;
  const hasWrite = categories.some((category) => category !== "read");
  if (categories.length > 1 && hasWrite) return true;
  return categories.some((category) => {
    if (category === "read") return false;
    if (category === "structural") return true;
    return preferences[category];
  });
}

export function requiresAgentSqlConfirmation(
  sql: string,
  dialect: string | undefined,
  preferences: SqlConfirmPreferences,
): boolean {
  const categories = statementCategories(sql, dialect);
  if (categories.length !== 1) return true;
  const category = categories[0];
  if (category === "read") return preferences.query;
  if (category === "structural") return true;
  return preferences[category];
}

export function statementLabel(sql: string): string {
  const normalized = sql
    .replace(/^\s*(?:(?:--[^\n]*(?:\n|$))|(?:\/\*[\s\S]*?\*\/))+\s*/i, "")
    .trim();
  const match = normalized.match(/^([A-Za-z]+)/);
  return match?.[1]?.toUpperCase() || "SQL";
}

export function formatSql(
  sql: string,
  options: { keywordCase?: "upper" | "lower"; indentSize?: number } = {},
): string {
  const keywordCase = options.keywordCase ?? "upper";
  const indentSize = options.indentSize === 4 ? 4 : 2;
  const tokenPattern =
    /('(?:''|[^'])*'|"(?:\"\"|[^"])*"|`(?:``|[^`])*`|--[^\n]*|\/\*[\s\S]*?\*\/|[A-Za-z_][A-Za-z0-9_$]*|\s+|.)/g;
  const tokens = sql.match(tokenPattern) ?? [];
  const renderKeyword = (keyword: string) => keywordCase === "lower" ? keyword.toLowerCase() : keyword.toUpperCase();
  let output = "";
  let depth = 0;
  let atLineStart = true;

  const append = (text: string) => {
    if (!text) return;
    if (atLineStart && text.trim()) {
      output += " ".repeat(indentSize * Math.max(0, depth));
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
        append(renderKeyword(keyword));
        if (startsBlock) {
          depth += 1;
          newline();
        } else {
          depth = Math.max(0, depth - 1);
        }
      } else if (keyword === "AND" || keyword === "OR" || keyword === "JOIN" || keyword.endsWith("JOIN")) {
        newline();
        append(renderKeyword(keyword));
      } else if (keyword === "BY") {
        append(renderKeyword(keyword));
        output += " ";
      } else {
        append(KEYWORDS.has(keyword) ? renderKeyword(keyword) : token);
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

