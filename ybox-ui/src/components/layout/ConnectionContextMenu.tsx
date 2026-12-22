import { errorMessage } from "@/lib/utils";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  Database,
  LoaderCircle,
  MoreHorizontal,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Trash2,
  Unplug,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "@/services/tauri";
import type { SavedConnection } from "@/types/domain";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { CreateDatabaseDialog } from "@/features/database/CreateDatabaseDialog";

export function ConnectionContextMenu({
  connection,
  connected,
  active,
  canCreateTable,
  onConnect,
  onDisconnect,
  onEdit,
  onRefresh,
  onCreateTable,
  onDeleted,
}: {
  connection: SavedConnection;
  connected: boolean;
  active: boolean;
  canCreateTable: boolean;
  onConnect: () => Promise<void>;
  onDisconnect: () => Promise<void>;
  onEdit: () => void;
  onRefresh: () => Promise<void>;
  onCreateTable: () => void;
  onDeleted: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const [testing, setTesting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [createDatabaseOpen, setCreateDatabaseOpen] = useState(false);

  const test = async () => {
    setTesting(true);
    try {
      const result = await api.testConnection({ ...connection, password: "" });
      if (result.success) {
        toast.success(`${connection.name} 连接正常`, { description: result.version });
      } else {
        toast.error("连接失败", { description: result.message });
      }
    } catch (reason) {
      toast.error("连接测试失败", {
        description: errorMessage(reason),
      });
    } finally {
      setTesting(false);
    }
  };

  const remove = async () => {
    setDeleting(true);
    try {
      await api.deleteConnection(connection.id);
      await queryClient.invalidateQueries({ queryKey: ["connections"] });
      await queryClient.invalidateQueries({ queryKey: ["sessions"] });
      onDeleted(connection.id);
      setConfirmDelete(false);
      toast.success("连接已删除");
    } catch (reason) {
      toast.error("删除失败", {
        description: errorMessage(reason),
      });
    } finally {
      setDeleting(false);
    }
  };

  return (
    <>
      <Dropdown.Root>
        <Dropdown.Trigger asChild>
          <button
            type="button"
            aria-label={`${connection.name} 操作`}
            title="连接操作"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-all hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:bg-muted data-[state=open]:opacity-100"
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>
        </Dropdown.Trigger>
        <Dropdown.Portal>
          <Dropdown.Content
            align="start"
            sideOffset={4}
            className="z-[80] min-w-44 rounded-lg border border-border bg-panel p-1 shadow-xl"
          >
            {connected ? (
              <Dropdown.Item
                onSelect={() => void onDisconnect()}
                className="flex items-center gap-2 rounded px-2 py-1.5 text-xs outline-none hover:bg-muted"
              >
                <Unplug className="h-3.5 w-3.5" />断开连接
              </Dropdown.Item>
            ) : (
              <Dropdown.Item
                onSelect={() => void onConnect()}
                className="flex items-center gap-2 rounded px-2 py-1.5 text-xs outline-none hover:bg-muted"
              >
                <Plug className="h-3.5 w-3.5" />连接
              </Dropdown.Item>
            )}
            <Dropdown.Item
              onSelect={() => void test()}
              disabled={testing}
              className="flex items-center gap-2 rounded px-2 py-1.5 text-xs outline-none hover:bg-muted"
            >
              {testing ? (
                <LoaderCircle className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              测试连接
            </Dropdown.Item>
            <Dropdown.Item
              onSelect={onEdit}
              className="flex items-center gap-2 rounded px-2 py-1.5 text-xs outline-none hover:bg-muted"
            >
              <Pencil className="h-3.5 w-3.5" />编辑连接
            </Dropdown.Item>
            {connection.database_type !== "sqlite" && connection.database_type !== "oracle" && connection.database_type !== "mongodb" && (
              <Dropdown.Item
                onSelect={() => setCreateDatabaseOpen(true)}
                disabled={!connected}
                title={connected ? undefined : "请先连接后再新建数据库"}
                className="flex items-center gap-2 rounded px-2 py-1.5 text-xs outline-none hover:bg-muted data-[disabled]:pointer-events-none data-[disabled]:opacity-45"
              >
                <Database className="h-3.5 w-3.5" />新建数据库
              </Dropdown.Item>
            )}
            {active && connected && (
              <>
                <Dropdown.Item
                  onSelect={() => void onRefresh()}
                  className="flex items-center gap-2 rounded px-2 py-1.5 text-xs outline-none hover:bg-muted"
                >
                  <RefreshCw className="h-3.5 w-3.5" />刷新数据库
                </Dropdown.Item>
                <Dropdown.Item
                  onSelect={onCreateTable}
                  disabled={!canCreateTable}
                  className="flex items-center gap-2 rounded px-2 py-1.5 text-xs outline-none hover:bg-muted"
                >
                  <Plus className="h-3.5 w-3.5" />新建数据表
                </Dropdown.Item>
              </>
            )}
            <Dropdown.Separator className="my-1 h-px bg-border" />
            <Dropdown.Item
              onSelect={() => setConfirmDelete(true)}
              className="flex items-center gap-2 rounded px-2 py-1.5 text-xs text-danger outline-none hover:bg-danger-soft"
            >
              <Trash2 className="h-3.5 w-3.5" />删除连接
            </Dropdown.Item>
          </Dropdown.Content>
        </Dropdown.Portal>
      </Dropdown.Root>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        onConfirm={remove}
        loading={deleting}
        title="删除数据库连接？"
        description={`将从 YBox 中移除“${connection.name}”的连接配置及已保存密码，不会删除数据库中的任何数据。`}
        confirmText="删除连接"
      />
      <CreateDatabaseDialog
        open={createDatabaseOpen}
        onOpenChange={setCreateDatabaseOpen}
        connectionId={connection.id}
        connection={connection}
      />
    </>
  );
}
