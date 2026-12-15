import type { SavedConnection } from "../types/domain";
import { DataBrowser, type DataBrowserProps } from "../components/data-browser/DataBrowser";

export interface DataBrowserPageProps extends DataBrowserProps {
  connection?: SavedConnection;
}

export type { DataBrowserProps } from "../components/data-browser/DataBrowser";

export function DataBrowserPage({ connection: _connection, ...props }: DataBrowserPageProps) {
  return <DataBrowser {...props} dialect={_connection?.database_type ?? props.dialect} readonly={_connection?.readonly ?? props.readonly} connectionName={_connection?.name} />;
}

