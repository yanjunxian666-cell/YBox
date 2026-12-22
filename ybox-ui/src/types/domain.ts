export type DatabaseType = "mysql" | "mariadb" | "postgres" | "sqlite" | "sqlserver" | "oracle" | "mongodb";

export interface SshTunnelInput {
  host: string;
  port: number;
  username: string;
  auth_method: "password" | "agent" | "key" | "auto" | "none";
  identity?: string | null;
  password?: string | null;
  clear_password?: boolean;
}

export interface SshTunnelConfig {
  host: string;
  port: number;
  username: string;
  auth_method: "password" | "agent" | "key" | "auto" | "none";
  identity?: string | null;
  timeout_secs?: number | null;
}

export interface ConnectionInput {
  id?: string;
  name: string;
  group_name?: string;
  database_type: DatabaseType;
  host?: string;
  port?: number;
  database: string;
  username?: string;
  password?: string;
  clear_password?: boolean;
  ssl_mode?: string;
  connect_timeout_secs?: number;
  readonly?: boolean;
  ssh?: SshTunnelInput | null;
}

export interface SavedConnection {
  id: string;
  name: string;
  group_name?: string;
  database_type: DatabaseType;
  host?: string;
  port?: number;
  database: string;
  username?: string;
  ssl_mode?: string;
  connect_timeout_secs?: number;
  readonly: boolean;
  has_password: boolean;
  ssh?: SshTunnelConfig | null;
  has_ssh_password?: boolean;
  created_at: string;
  updated_at: string;
}

export interface ColumnInfo {
  name: string;
  data_type: string;
  length?: number | null;
  precision?: number | null;
  scale?: number | null;
  nullable: boolean;
  primary_key: boolean;
  auto_increment: boolean;
  default_value?: string;
  comment?: string;
}

export interface IndexInfo {
  name: string;
  columns: string[];
  unique: boolean;
  primary: boolean;
  index_type?: string;
}

export interface ForeignKeyInfo {
  name: string;
  columns: string[];
  referenced_schema?: string;
  referenced_table: string;
  referenced_columns: string[];
  on_update?: string;
  on_delete?: string;
}

export interface TableSummary {
  name: string;
  schema?: string;
  kind: string;
  comment?: string;
  estimated_rows?: number;
  size_bytes?: number;
}

export interface TableMetadata {
  name: string;
  schema?: string;
  database: string;
  kind: string;
  comment?: string;
  columns: ColumnInfo[];
  indexes: IndexInfo[];
  foreign_keys: ForeignKeyInfo[];
  ddl?: string;
  capabilities: TableCapabilities;
}

export interface TableCapabilities {
  insert: boolean;
  update: boolean;
  delete: boolean;
  create: boolean;
  alter: boolean;
  truncate: boolean;
}

export interface SchemaInfo {
  name: string;
  owner?: string;
}

export interface DatabaseInfo {
  name: string;
  size_bytes?: number;
}

export interface DatabaseObjectCounts {
  tables: number;
  views: number;
  procedures?: number | null;
  functions?: number | null;
  triggers?: number | null;
  events?: number | null;
}

export interface ErModel {
  database: string;
  schema?: string;
  tables: TableMetadata[];
}

export interface DatabaseOverview {
  database: string;
  database_type: DatabaseType;
  version: string;
  table_count: number;
  view_count: number;
  index_count: number;
  size_bytes?: number;
  schema?: string;
  tables: TableSummary[];
  active_connections?: number;
  charset?: string;
}

export interface DataFilter {
  column: string;
  operator: "eq" | "neq" | "contains" | "gt" | "gte" | "lt" | "lte" | "is_null" | "not_null";
  value?: string;
}

export interface SortSpec {
  column: string;
  direction: "asc" | "desc";
}

export interface TableDataRequest {
  connection_id: string;
  database: string;
  schema?: string;
  table: string;
  page: number;
  page_size: number;
  filters: DataFilter[];
  search?: string;
  sort?: SortSpec;
}

export interface DataRow {
  values: Record<string, unknown>;
}

export interface TableDataResult {
  columns: ColumnInfo[];
  rows: DataRow[];
  total?: number;
  page: number;
  page_size: number;
  duration_ms: number;
}

export interface SqlRequest {
  connection_id: string;
  database: string;
  schema?: string;
  sql: string;
  max_rows: number;
  timeout_secs: number;
  confirm_unsafe?: boolean;
  query_id?: string;
}

export interface SqlResult {
  columns: string[];
  rows: Record<string, unknown>[];
  affected_rows?: number | null;
  duration_ms: number;
  statement_type: string;
  truncated: boolean;
  messages: string[];
}

export interface ColumnDefinition {
  name: string;
  data_type: string;
  length?: number;
  nullable: boolean;
  primary_key: boolean;
  auto_increment: boolean;
  default_value?: string;
  comment?: string;
}

export interface CreateTableRequest {
  connection_id: string;
  database: string;
  schema?: string;
  table: string;
  columns: ColumnDefinition[];
  charset?: string;
  collation?: string;
}

export interface CreateDatabaseRequest {
  connection_id: string;
  name: string;
  charset?: string;
  collation?: string;
}

export interface AddColumnRequest {
  connection_id: string;
  database: string;
  schema?: string;
  table: string;
  column: ColumnDefinition;
}

export interface CreateIndexRequest {
  connection_id: string;
  database: string;
  schema?: string;
  table: string;
  name: string;
  columns: string[];
  unique: boolean;
}

export interface RowMutationRequest {
  connection_id: string;
  database: string;
  schema?: string;
  table: string;
  values: Record<string, string | null>;
}

export interface UpdateRowRequest extends RowMutationRequest {
  key_values: Record<string, string | null>;
}

export interface DeleteRowsRequest {
  connection_id: string;
  database: string;
  schema?: string;
  table: string;
  key_values: Record<string, string | null>[];
}

export interface DropObjectRequest {
  connection_id: string;
  database: string;
  schema?: string;
  object_type: "table" | "column" | "index";
  name: string;
  table?: string;
  confirm: boolean;
}

export interface ConnectionTestResult {
  success: boolean;
  message: string;
  version?: string;
  latency_ms?: number;
}

export interface SessionInfo {
  connection_id: string;
  database: string;
  active_database?: string;
  connected_databases: string[];
  database_type: DatabaseType;
  connected_at: string;
}

export interface SqlHistoryEntry {
  id: string;
  connection_id: string;
  connection_name?: string;
  database: string;
  sql: string;
  status: "success" | "error";
  duration_ms: number;
  error?: string;
  favorite: boolean;
  executed_at: string;
}

export interface RecentTable {
  connection_id: string;
  connection_name: string;
  database: string;
  schema?: string;
  table: string;
  visited_at: string;
}

export interface ErLayout {
  id: string;
  connection_id: string;
  database: string;
  schema?: string;
  name: string;
  positions: Record<string, { x: number; y: number }>;
  viewport?: { x: number; y: number; zoom: number };
  show_fields: boolean;
  updated_at: string;
}

export interface WorkspaceSnapshot {
  active_connection_id?: string;
  database?: string;
  schema?: string;
  tabs: Array<{
    id: string;
    kind: "overview" | "structure" | "data" | "er" | "sql" | "redis" | "settings";
    title: string;
    table?: string;
    schema?: string;
    database?: string;
    connection_id?: string;
  }>;
  active_tab_id?: string;
}

