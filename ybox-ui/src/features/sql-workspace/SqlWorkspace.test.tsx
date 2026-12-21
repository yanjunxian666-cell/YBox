import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { SqlWorkspace } from "./SqlWorkspace";
import { isUnsafeSql, splitSqlStatements, sqlStatementCategory } from "./sql-utils";

vi.mock("monaco-editor", () => ({}));
vi.mock("./SqlCodeEditor", () => ({
  SqlCodeEditor: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="SQL" value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));
vi.mock("@/services/tauri", () => ({
  api: {
    getErModel: vi.fn(async () => ({ tables: [] })),
    listDatabases: vi.fn(async () => []),
    listSchemas: vi.fn(async () => []),
  },
}));

afterEach(() => localStorage.clear());

it("handles MySQL hash comments, routine bodies and custom delimiters", () => {
  expect(splitSqlStatements("# note; drop\nSELECT 1; SELECT 2", "mysql")).toEqual(["# note; drop\nSELECT 1", "SELECT 2"]);
  const routine = "CREATE PROCEDURE p()\nBEGIN\n  SELECT 1;\n  SELECT 2;\nEND";
  expect(splitSqlStatements(`${routine}; SELECT 3;`, "mysql")).toEqual([routine, "SELECT 3"]);
  const delimited = "DELIMITER $$\nCREATE PROCEDURE p() BEGIN SELECT 1; END$$\nDELIMITER ;\nSELECT 2;";
  expect(splitSqlStatements(delimited, "mysql")).toEqual(["CREATE PROCEDURE p() BEGIN SELECT 1; END", "SELECT 2"]);
  expect(sqlStatementCategory("#note\nSELECT 1")).toBe("read");
});

it("keeps PostgreSQL dollar-quoted strings and function bodies together", () => {
  const body = "CREATE FUNCTION fixture() RETURNS text AS $body$ BEGIN RETURN $$one;two$$; END; $body$ LANGUAGE plpgsql";
  const select = "SELECT $$three;four$$, $tag$five;-- six$tag$, sample$label$ FROM items";
  expect(splitSqlStatements(`${body}; ${select};`, "postgres")).toEqual([body, select]);
  expect(splitSqlStatements("SELECT $tag$unfinished; SELECT 2", "postgres")).toEqual(["SELECT $tag$unfinished; SELECT 2"]);
});

it("flushes the last draft on a database switch or disconnect without overwriting another draft", async () => {
  const primaryKey = "ybox.sql-draft.fixture.primary.tab.query";
  const analyticsKey = "ybox.sql-draft.fixture.analytics.tab.query";
  localStorage.setItem(primaryKey, "SELECT 1");
  localStorage.setItem(analyticsKey, "SELECT 2");
  const queryClient = new QueryClient();
  const workspace = (database: string) => (
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <SqlWorkspace connectionId="fixture" database={database} active={false} workspaceTabId="query" />
      </QueryClientProvider>
    </StrictMode>
  );

  const editor = render(workspace("primary"));
  const textbox = await screen.findByRole("textbox", { name: "SQL" });
  expect(textbox).toHaveValue("SELECT 1");
  fireEvent.change(textbox, { target: { value: "SELECT 10" } });
  editor.rerender(workspace("analytics"));

  expect(localStorage.getItem(primaryKey)).toBe("SELECT 10");
  const analytics = await screen.findByRole("textbox", { name: "SQL" });
  expect(analytics).toHaveValue("SELECT 2");
  fireEvent.change(analytics, { target: { value: "" } });
  editor.unmount();

  expect(localStorage.getItem(analyticsKey)).toBe("");
});

it("keeps the draft across schema changes and falls back to legacy schema-scoped drafts", async () => {
  const legacyKey = "ybox.sql-draft.fixture.primary.public.tab.query";
  const storageKey = "ybox.sql-draft.fixture.primary.tab.query";
  localStorage.setItem(legacyKey, "SELECT legacy");
  const queryClient = new QueryClient();
  const workspace = (schema: string) => (
    <QueryClientProvider client={queryClient}>
      <SqlWorkspace connectionId="fixture" database="primary" schema={schema} active={false} workspaceTabId="query" />
    </QueryClientProvider>
  );
  const view = render(workspace("public"));
  const textbox = await screen.findByRole("textbox", { name: "SQL" });
  expect(textbox).toHaveValue("SELECT legacy");
  fireEvent.change(textbox, { target: { value: "SELECT edited" } });
  view.rerender(workspace("app"));
  expect(await screen.findByRole("textbox", { name: "SQL" })).toHaveValue("SELECT edited");
  view.unmount();
  expect(localStorage.getItem(storageKey)).toBe("SELECT edited");
});

it("asks before write CTEs, SELECT INTO and EXPLAIN ANALYZE writes", () => {
  expect(isUnsafeSql("WITH t AS (SELECT 1) SELECT * FROM t", "postgres")).toBe(false);
  for (const sql of ["WITH t AS (DELETE FROM items RETURNING id) SELECT * FROM t", "SELECT id INTO archive FROM items", "EXPLAIN ANALYZE UPDATE items SET n=0"]) {
    expect(isUnsafeSql(sql, "postgres")).toBe(true);
  }
});
