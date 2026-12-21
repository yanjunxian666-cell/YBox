import { describe, expect, it } from "vitest";
import {
  formatSql,
  isUnsafeSql,
  requiresAgentSqlConfirmation,
  requiresManualSqlConfirmation,
  splitSqlStatements,
  sqlStatementCategory,
} from "./sql-utils";

describe("sql-utils", () => {
  it("formats SQL with configurable keyword case and indentation", () => {
    const sql = "select id, name from users where active = 1";
    expect(formatSql(sql)).toBe("SELECT\n  id,\n  name\nFROM\n  users\nWHERE\n  active = 1");
    expect(formatSql(sql, { keywordCase: "lower", indentSize: 4 })).toBe(
      "select\n    id,\n    name\nfrom\n    users\nwhere\n    active = 1",
    );
    expect(formatSql("SELECT Id, Name FROM Users", { keywordCase: "upper", indentSize: 2 })).toContain("Id");
    expect(formatSql("SELECT Id, Name FROM Users")).toContain("Users");
  });

  it("classifies statements for confirmation prompts", () => {
    expect(sqlStatementCategory("SELECT 1")).toBe("read");
    expect(sqlStatementCategory("-- note\nINSERT INTO t VALUES (1)")).toBe("insert");
    expect(sqlStatementCategory("UPDATE t SET n = 1")).toBe("update");
    expect(sqlStatementCategory("DELETE FROM t")).toBe("delete");
    expect(sqlStatementCategory("WITH t AS (SELECT 1) SELECT * FROM t")).toBe("read");
    expect(sqlStatementCategory("WITH t AS (DELETE FROM x RETURNING id) SELECT * FROM t")).toBe("structural");
    expect(sqlStatementCategory("EXPLAIN ANALYZE UPDATE t SET n = 0")).toBe("structural");
    expect(sqlStatementCategory("SELECT id INTO archive FROM items")).toBe("structural");
    expect(sqlStatementCategory("CREATE TABLE t (id INT)")).toBe("structural");
    expect(sqlStatementCategory("CALL proc()")).toBe("structural");
    expect(sqlStatementCategory("SELECT 'DELETE' AS word, 1 /* UPDATE */")).toBe("read");
    expect(sqlStatementCategory("WITH t AS (SELECT 'INSERT') SELECT * FROM t")).toBe("read");
    expect(isUnsafeSql("SELECT 'UPDATE' AS label")).toBe(false);
  });

  it("applies manual confirmation preferences", () => {
    const preferences = { insert: false, update: true, delete: true };
    expect(requiresManualSqlConfirmation("SELECT 1", undefined, preferences)).toBe(false);
    expect(requiresManualSqlConfirmation("INSERT INTO t VALUES (1)", undefined, preferences)).toBe(false);
    expect(requiresManualSqlConfirmation("UPDATE t SET n = 1", undefined, preferences)).toBe(true);
    expect(requiresManualSqlConfirmation("DELETE FROM t", undefined, preferences)).toBe(true);
    expect(requiresManualSqlConfirmation("INSERT INTO t VALUES (1); INSERT INTO t VALUES (2)", undefined, preferences)).toBe(true);
    expect(requiresManualSqlConfirmation("CREATE TABLE t (id INT)", undefined, preferences)).toBe(true);
    expect(requiresManualSqlConfirmation("SELECT 1; SELECT 2", undefined, preferences)).toBe(false);
  });

  it("applies agent confirmation preferences", () => {
    const preferences = { query: true, insert: false, update: true, delete: false };
    expect(requiresAgentSqlConfirmation("SELECT 1", undefined, preferences)).toBe(true);
    expect(requiresAgentSqlConfirmation("INSERT INTO t VALUES (1)", undefined, preferences)).toBe(false);
    expect(requiresAgentSqlConfirmation("UPDATE t SET n = 1", undefined, preferences)).toBe(true);
    expect(requiresAgentSqlConfirmation("DELETE FROM t", undefined, preferences)).toBe(false);
    expect(requiresAgentSqlConfirmation("CREATE TABLE t (id INT)", undefined, preferences)).toBe(true);
    expect(requiresAgentSqlConfirmation("SELECT 1; SELECT 2", undefined, preferences)).toBe(true);
  });

  it("keeps the unsafe SQL helper consistent with the classifier", () => {
    expect(isUnsafeSql("SELECT * FROM t")).toBe(false);
    expect(isUnsafeSql("UPDATE t SET n = 1")).toBe(true);
    expect(splitSqlStatements("SELECT 1; SELECT 2")).toHaveLength(2);
  });
});
