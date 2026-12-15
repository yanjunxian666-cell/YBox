import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { SqlWorkspace } from "./SqlWorkspace";
import { isUnsafeSql, splitSqlStatements } from "./sql-utils";

vi.mock("monaco-editor", () => ({}));
vi.mock("./SqlCodeEditor", () => ({
  SqlCodeEditor: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="SQL" value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));
vi.mock("../../services/tauri", () => ({
  api: {
    getErModel: vi.fn(async () => ({ tables: [] })),
    listDatabases: vi.fn(async () => []),
    listSchemas: vi.fn(async () => []),
  },
}));

afterEach(() => localStorage.clear());

it("keeps PostgreSQL dollar-quoted strings and function bodies together", () => {
  const body = "CREATE FUNCTION fixture() RETURNS text AS $body$ BEGIN RETURN $$one;two$$; END; $body$ LANGUAGE plpgsql";
  const select = "SELECT $$three;four$$, $tag$five;-- six$tag$, sample$label$ FROM items";
  expect(splitSqlStatements(`${body}; ${select};`, "postgres")).toEqual([body, select]);
  expect(splitSqlStatements("SELECT $tag$unfinished; SELECT 2", "postgres")).toEqual(["SELECT $tag$unfinished; SELECT 2"]);
});

it("flushes the last draft on a database switch or disconnect without overwriting another draft", () => {
  const primaryKey = "ybox.sql-draft.fixture.primary.default.tab.query";
  const analyticsKey = "ybox.sql-draft.fixture.analytics.default.tab.query";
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
  expect(screen.getByRole("textbox", { name: "SQL" })).toHaveValue("SELECT 1");
  fireEvent.change(screen.getByRole("textbox", { name: "SQL" }), { target: { value: "SELECT 10" } });
  editor.rerender(workspace("analytics"));

  expect(localStorage.getItem(primaryKey)).toBe("SELECT 10");
  expect(screen.getByRole("textbox", { name: "SQL" })).toHaveValue("SELECT 2");
  fireEvent.change(screen.getByRole("textbox", { name: "SQL" }), { target: { value: "" } });
  editor.unmount();

  expect(localStorage.getItem(analyticsKey)).toBe("");
});

it("asks before write CTEs, SELECT INTO and EXPLAIN ANALYZE writes", () => {
  expect(isUnsafeSql("WITH t AS (SELECT 1) SELECT * FROM t", "postgres")).toBe(false);
  for (const sql of ["WITH t AS (DELETE FROM items RETURNING id) SELECT * FROM t", "SELECT id INTO archive FROM items", "EXPLAIN ANALYZE UPDATE items SET n=0"]) {
    expect(isUnsafeSql(sql, "postgres")).toBe(true);
  }
});
