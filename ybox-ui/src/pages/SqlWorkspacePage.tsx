import type { TableMetadata } from "../types/domain";
import { SqlWorkspace } from "../components/sql-workspace/SqlWorkspace";
import { useWorkspace } from "../stores/workspace";

export interface SqlWorkspacePageProps {
  active?: boolean;
  workspaceTabId?: string;
  connectionId: string;
  database: string;
  schema?: string;
  tables?: TableMetadata[];
  initialSql?: string;
  queryTimeout?: number;
  connectionName?: string;
  connectionType?: "mysql" | "postgres" | "sqlite";
  onDatabaseChange?: (database: string) => void | Promise<void>;
}

export function SqlWorkspacePage(props: SqlWorkspacePageProps) {
  const queryTimeout = useWorkspace((state) => state.queryTimeout);
  return <SqlWorkspace {...props} queryTimeout={queryTimeout} />;
}

