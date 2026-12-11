import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { Pencil, Plug, RefreshCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "../../services/tauri";
import type { SavedConnection } from "../../types/domain";
import { useWorkspace } from "../../stores/workspace";
import { ConfirmDialog } from "../ui/ConfirmDialog";

export function ConnectionMenu({
  connection,
  onEdit,
  onDeleted,
}: {
  connection: SavedConnection;
  onEdit: (connection: SavedConnection) => void;
  onDeleted: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const setConnection = useWorkspace((state) => state.setConnection);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [testing, setTesting] = useState(false);

  const connect = async () => {
    try {
      const session = await api.connect(connection.id);
      setConnection(session.connection_id, session.database, "");
      await queryClient.invalidateQueries({ queryKey: ["sessions"] });
      await queryClient.invalidateQueries({ queryKey: ["databases", connection.id] });
      toast.success(`已连接到 ${connection.name}`);
    } catch (reason) {
      toast.error("连接失败", { description: reason instanceof Error ? reason.message : String(reason) });
    }
  };

  const test = async () => {
    setTesting(true);
    try {
      const result = await api.testConnection({ ...connection, password: "" });
      if (result.success) toast.success(`${connection.name} 连接正常`, { description: result.version });
      else toast.error("连接失败", { description: result.message });
    } catch (reason) {
      toast.error("连接测试失败", { description: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      setTesting(false);
    }
  };

  const remove = async () => {
    try {
      await api.deleteConnection(connection.id);
      await queryClient.invalidateQueries({ queryKey: ["connections"] });
      await queryClient.invalidateQueries({ queryKey: ["sessions"] });
      onDeleted(connection.id);
      setConfirmDelete(false);
      toast.success("连接已删除");
    } catch (reason) {
      toast.error("删除失败", { description: reason instanceof Error ? reason.message : String(reason) });
    }
  };

  return (
    <>
      <Dropdown.Root>
        <Dropdown.Trigger asChild>
          <button
            className="hidden h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground group-hover:flex"
            aria-label={`${connection.name} 操作`}
            onClick={(event) => event.stopPropagation()}
          >
            <span className="text-base leading-none">⋯</span>
          </button>
        </Dropdown.Trigger>
        <Dropdown.Portal>
          <Dropdown.Content align="start" sideOffset={4} className="z-[80] min-w-40 rounded-lg border border-border bg-panel p-1 shadow-xl">
            <Dropdown.Item onSelect={connect} className="flex items-center gap-2 rounded px-2 py-1.5 text-xs outline-none hover:bg-muted"><Plug className="h-3.5 w-3.5" />连接</Dropdown.Item>
            <Dropdown.Item onSelect={test} disabled={testing} className="flex items-center gap-2 rounded px-2 py-1.5 text-xs outline-none hover:bg-muted"><RefreshCw className={`h-3.5 w-3.5 ${testing ? "animate-spin" : ""}`} />测试连接</Dropdown.Item>
            <Dropdown.Item onSelect={() => onEdit(connection)} className="flex items-center gap-2 rounded px-2 py-1.5 text-xs outline-none hover:bg-muted"><Pencil className="h-3.5 w-3.5" />编辑连接</Dropdown.Item>
            <Dropdown.Separator className="my-1 h-px bg-border" />
            <Dropdown.Item onSelect={() => setConfirmDelete(true)} className="flex items-center gap-2 rounded px-2 py-1.5 text-xs text-danger outline-none hover:bg-danger-soft"><Trash2 className="h-3.5 w-3.5" />删除连接</Dropdown.Item>
          </Dropdown.Content>
        </Dropdown.Portal>
      </Dropdown.Root>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        onConfirm={remove}
        title="删除数据库连接？"
        description={`将从 YBox 中移除“${connection.name}”的连接配置及已保存密码，不会删除数据库中的任何数据。`}
        confirmText="删除连接"
      />
    </>
  );
}

