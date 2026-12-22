import { Database, Plus } from "lucide-react";
import type { DatabaseType } from "@/types/domain";
import { databaseMeta } from "@/features/connections/connection-catalog";
import { EmptyState } from "../ui/EmptyState";
import { Button } from "../ui/Button";

const engines = ["mysql", "mariadb", "postgres", "sqlserver", "oracle", "sqlite", "mongodb"] as const;

export function Welcome({ onNewConnection }: { onNewConnection: (type?: DatabaseType) => void }) {
  return (
    <EmptyState
      icon={Database}
      title="选择数据库连接"
      description="从左侧打开已有连接，或创建新的数据库连接。"
      action={
        <div className="flex flex-wrap justify-center gap-2">
          <Button variant="default" onClick={() => onNewConnection()}><Plus className="size-4" />新建连接</Button>
          {engines.map((type) => <Button key={type} onClick={() => onNewConnection(type)}>{databaseMeta[type].label}</Button>)}
        </div>
      }
    />
  );
}
