import { useEffect } from "react";
import { useWorkspace } from "../../stores/workspace";
import { SqlWorkspacePage } from "../../pages/SqlWorkspacePage";

export function SqlWorkspaceTab(props: Parameters<typeof SqlWorkspacePage>[0]) {
  const clearInitialSql = useWorkspace((state) => state.clearInitialSql);
  useEffect(() => {
    if (!props.initialSql) return;
    clearInitialSql(props.connectionId, props.database, props.schema);
  }, [clearInitialSql, props.connectionId, props.database, props.initialSql, props.schema]);
  return <SqlWorkspacePage {...props} />;
}

