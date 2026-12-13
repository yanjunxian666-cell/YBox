import { useEffect } from "react";
import { useWorkspace } from "../../stores/workspace";
import { SqlWorkspacePage } from "../../pages/SqlWorkspacePage";

export function SqlWorkspaceTab(props: Parameters<typeof SqlWorkspacePage>[0]) {
  const clearInitialSql = useWorkspace((state) => state.clearInitialSql);
  useEffect(() => {
    if (props.initialSql && props.workspaceTabId) clearInitialSql(props.workspaceTabId);
  }, [clearInitialSql, props.initialSql, props.workspaceTabId]);
  return <SqlWorkspacePage {...props} />;
}

