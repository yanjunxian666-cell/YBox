import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  AddColumnRequest,
  ConnectionInput,
  ConnectionTestResult,
  CreateIndexRequest,
  CreateTableRequest,
  CreateDatabaseRequest,
  DatabaseInfo,
  DatabaseObjectCounts,
  DatabaseOverview,
  DeleteRowsRequest,
  DropObjectRequest,
  ErLayout,
  ErModel,
  RecentTable,
  RowMutationRequest,
  SavedConnection,
  SchemaInfo,
  SessionInfo,
  SqlHistoryEntry,
  SqlRequest,
  SqlResult,
  TableDataRequest,
  TableDataResult,
  TableMetadata,
  TableSummary,
  UpdateRowRequest,
  WorkspaceSnapshot,
} from "../types/domain";

export const isTauri = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function command<T>(name: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) {
    throw new Error("当前处于浏览器预览模式。请运行 `npm run tauri dev` 以连接真实数据库。");
  }
  try {
    return await invoke<T>(name, args);
  } catch (reason) {
    if (reason instanceof Error) throw reason;
    const message = typeof reason === "string" ? reason
      : reason && typeof reason === "object" && "message" in reason && typeof reason.message === "string" ? reason.message
      : "";
    throw new Error(message.trim() || "桌面应用请求失败。", { cause: reason });
  }
}

export const api = {
  listConnections: () => command<SavedConnection[]>("list_connections"),
  saveConnection: (input: ConnectionInput) =>
    command<SavedConnection>("save_connection", { input }),
  deleteConnection: (id: string) => command<void>("delete_connection", { connectionId: id }),
  testConnection: (input: ConnectionInput) =>
    command<ConnectionTestResult>("test_connection", { input }),
  connect: (id: string, openDefault = true) =>
    command<SessionInfo>("connect_connection", { connectionId: id, openDefault }),
  disconnect: (id: string) => command<void>("disconnect_connection", { connectionId: id }),
  listSessions: () => command<SessionInfo[]>("list_sessions"),
  listDatabases: (connectionId: string) =>
    command<DatabaseInfo[]>("list_databases", { connectionId }),
  selectDatabase: (connectionId: string, database: string) =>
    command<SessionInfo>("select_database", { connectionId, database }),
  disconnectDatabase: (connectionId: string, database: string) =>
    command<SessionInfo>("disconnect_database", { connectionId, database }),
  listSchemas: (connectionId: string, database?: string) =>
    command<SchemaInfo[]>("list_schemas", { connectionId, database: database ?? null }),
  listTables: (connectionId: string, database: string, schema?: string) =>
    command<TableSummary[]>("list_tables", { connectionId, database, schema: schema ?? null }),
  getTableMetadata: (
    connectionId: string,
    database: string,
    table: string,
    schema?: string,
  ) =>
    command<TableMetadata>("get_table_metadata", {
      connectionId,
      database,
      table,
      schema: schema ?? null,
    }),
  getErModel: (connectionId: string, database: string, schema?: string) =>
    command<ErModel>("get_er_model", {
      connectionId,
      database,
      schema: schema ?? null,
    }),
  getOverview: (connectionId: string, database: string, schema?: string) =>
    command<DatabaseOverview>("get_overview", {
      connectionId,
      database,
      schema: schema ?? null,
    }),
  getObjectCounts: (connectionId: string, database: string, schema?: string) =>
    command<DatabaseObjectCounts>("get_object_counts", {
      connectionId,
      database,
      schema: schema ?? null,
    }),
  getTableData: (request: TableDataRequest) => command<TableDataResult>("get_table_data", { request }),
  insertRow: (request: RowMutationRequest) => command<number>("insert_row", { request }),
  updateRow: (request: UpdateRowRequest) => command<number>("update_row", { request }),
  deleteRows: (request: DeleteRowsRequest) => command<number>("delete_rows", { request }),
  executeSql: (request: SqlRequest) => command<SqlResult>("execute_sql", { request }),
  cancelQuery: (queryId: string) => command<boolean>("cancel_query", { queryId }),
  createTable: (request: CreateTableRequest) => command<void>("create_table", { request }),
  createDatabase: (request: CreateDatabaseRequest) => command<void>("create_database", { request }),
  addColumn: (request: AddColumnRequest) => command<void>("add_column", { request }),
  createIndex: (request: CreateIndexRequest) => command<void>("create_index", { request }),
  dropObject: (request: DropObjectRequest) => command<void>("drop_object", { request }),
  exportData: (request: TableDataRequest & { format: "csv" | "json"; path?: string }) =>
    command<{ filename: string; content: string; mime_type: string; path?: string | null; rows?: number }>("export_data", { request }),
  listSqlHistory: (limit = 100) => command<SqlHistoryEntry[]>("list_sql_history", { limit }),
  toggleSqlFavorite: (id: string, favorite: boolean) => command<void>("toggle_sql_favorite", { id, favorite }),
  deleteSqlHistory: (id: string) => command<void>("delete_sql_history", { id }),
  listRecentTables: () => command<RecentTable[]>("list_recent_tables"),
  addRecentTable: (recent: RecentTable) => command<void>("add_recent_table", { recent }),
  getWorkspace: () => command<WorkspaceSnapshot | null>("get_workspace"),
  saveWorkspace: (workspace: WorkspaceSnapshot) => command<void>("save_workspace", { workspace }),
  listErLayouts: (connectionId: string, database: string) =>
    command<ErLayout[]>("list_er_layouts", { connectionId, database }),
  saveErLayout: (layout: ErLayout) => command<void>("save_er_layout", { layout }),
  deleteErLayout: (id: string) => command<void>("delete_er_layout", { id }),
  getSetting: <T>(key: string) => command<T | null>("get_setting", { key }),
  setSetting: (key: string, value: unknown) => command<void>("set_setting", { key, value }),
};

export async function pickSqliteFile(): Promise<string | null> {
  const selected = await open({
    multiple: false,
    directory: false,
    filters: [{ name: "SQLite Database", extensions: ["db", "sqlite", "sqlite3"] }],
  });
  return typeof selected === "string" ? selected : null;
}

export async function pickExportPath(filename: string, format: string): Promise<string | null> {
  return save({
    defaultPath: filename,
    filters: [{ name: format.toUpperCase(), extensions: [format] }],
  });
}

export { open, save };

