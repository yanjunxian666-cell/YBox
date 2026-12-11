import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Database, FolderInput, KeyRound, LoaderCircle, PlugZap, XCircle } from "lucide-react";
import { toast } from "sonner";
import { api, isTauri, pickSqliteFile } from "../../services/tauri";
import { useWorkspace } from "../../stores/workspace";
import type { ConnectionInput, ConnectionTestResult, DatabaseType, SavedConnection } from "../../types/domain";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Input, Select } from "../ui/Input";
import { Modal } from "../ui/Modal";

const emptyForm: ConnectionInput = {
  name: "",
  group_name: "",
  database_type: "mysql",
  host: "localhost",
  port: 3306,
  database: "",
  username: "root",
  password: "",
  ssl_mode: "prefer",
  connect_timeout_secs: 10,
  readonly: false,
};

const databaseMeta: Record<DatabaseType, { label: string; port: number; user: string }> = {
  mysql: { label: "MySQL", port: 3306, user: "root" },
  postgres: { label: "PostgreSQL", port: 5432, user: "postgres" },
  sqlite: { label: "SQLite", port: 0, user: "" },
};

export function ConnectionDialog({
  open,
  onOpenChange,
  connection,
  defaultGroupName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection?: SavedConnection | null;
  defaultGroupName?: string;
}) {
  const queryClient = useQueryClient();
  const setConnection = useWorkspace((state) => state.setConnection);
  const defaultReadonly = useWorkspace((state) => state.defaultReadonly);
  const [form, setForm] = useState<ConnectionInput>(emptyForm);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setError("");
    setTestResult(null);
    setForm(
      connection
        ? {
            id: connection.id,
            name: connection.name,
            group_name: connection.group_name ?? "",
            database_type: connection.database_type,
            host: connection.host ?? "",
            port: connection.port ?? databaseMeta[connection.database_type].port,
            database: connection.database,
            username: connection.username ?? "",
            password: "",
            ssl_mode: connection.ssl_mode ?? "prefer",
            connect_timeout_secs: connection.connect_timeout_secs ?? 10,
            readonly: connection.readonly,
          }
        : { ...emptyForm, group_name: defaultGroupName ?? "", readonly: defaultReadonly },
    );
  }, [open, connection, defaultGroupName, defaultReadonly]);

  const update = <Key extends keyof ConnectionInput>(key: Key, value: ConnectionInput[Key]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setTestResult(null);
  };

  const changeType = (databaseType: DatabaseType) => {
    const meta = databaseMeta[databaseType];
    setForm((current) => ({
      ...current,
      database_type: databaseType,
      port: meta.port,
      host: databaseType === "sqlite" ? "" : current.host || "localhost",
      username: databaseType === "sqlite" ? "" : current.username || meta.user,
      database: databaseType === "sqlite" ? current.database : "",
    }));
    setTestResult(null);
  };

  const chooseSqlite = async () => {
    try {
      const path = await pickSqliteFile();
      if (path) {
        const name = path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || "SQLite";
        setForm((current) => ({ ...current, database: path, name: current.name || name }));
        setTestResult(null);
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const test = async () => {
    setTesting(true);
    setError("");
    setTestResult(null);
    try {
      const result = await api.testConnection(form);
      setTestResult(result);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setTestResult({ success: false, message });
    } finally {
      setTesting(false);
    }
  };

  const submit = async () => {
    setSaving(true);
    setError("");
    try {
      const saved = await api.saveConnection(form);
      await queryClient.invalidateQueries({ queryKey: ["connections"] });
      try {
        const session = await api.connect(saved.id);
        setConnection(session.connection_id, session.database, "");
        await queryClient.invalidateQueries({ queryKey: ["sessions"] });
        await queryClient.invalidateQueries({ queryKey: ["databases", session.connection_id] });
      } catch (reason) {
        toast.info("连接已保存，但自动连接失败", {
          description: reason instanceof Error ? reason.message : String(reason),
        });
      }
      toast.success(connection ? "连接配置已更新" : "数据库连接已创建");
      onOpenChange(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setSaving(false);
    }
  };

  const isSqlite = form.database_type === "sqlite";

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={connection ? "编辑数据库连接" : "新建数据库连接"}
      description="连接信息保存在本机，密码由系统安全存储保护。"
      className="max-w-[600px]"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>取消</Button>
          <Button onClick={test} disabled={testing || saving || !form.name || !form.database}>
            {testing ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
            测试连接
          </Button>
          <Button variant="default" onClick={submit} disabled={saving || testing || !form.name || !form.database}>
            {saving && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
            {saving ? "保存中…" : "保存并连接"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid grid-cols-[120px_1fr] items-center gap-3">
          <label className="text-xs font-medium">连接名称 <span className="text-danger">*</span></label>
          <Input value={form.name} onChange={(event) => update("name", event.target.value)} placeholder="例如：开发环境" autoFocus />
        </div>
        <div className="grid grid-cols-[120px_1fr] items-center gap-3">
          <label className="text-xs font-medium">数据库类型</label>
          <div className="flex gap-2">
            {(Object.keys(databaseMeta) as DatabaseType[]).map((type) => (
              <button
                key={type}
                onClick={() => changeType(type)}
                className={`flex h-9 flex-1 items-center justify-center gap-2 rounded-md border text-xs transition-colors ${
                  form.database_type === type
                    ? "border-primary bg-primary-soft text-primary"
                    : "border-border bg-panel text-muted-foreground hover:bg-muted"
                }`}
              >
                <Database className="h-3.5 w-3.5" />
                {databaseMeta[type].label}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-[120px_1fr] items-center gap-3">
          <label className="text-xs font-medium">连接分组</label>
          <Input value={form.group_name ?? ""} onChange={(event) => update("group_name", event.target.value)} placeholder="可选，例如：项目 / 生产环境" />
        </div>

        {isSqlite ? (
          <div className="grid grid-cols-[120px_1fr] items-start gap-3">
            <label className="pt-2 text-xs font-medium">数据库文件 <span className="text-danger">*</span></label>
            <div className="space-y-2">
              <div className="flex gap-2">
                <Input value={form.database} onChange={(event) => update("database", event.target.value)} placeholder="选择或输入 .db / .sqlite 文件路径" />
                <Button onClick={chooseSqlite}><FolderInput className="h-3.5 w-3.5" />浏览</Button>
              </div>
              <p className="text-[11px] text-muted-foreground">本地文件必须是已存在的 SQLite 数据库。</p>
            </div>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-[120px_1fr] gap-3">
              <label className="text-xs font-medium">主机地址</label>
              <Input value={form.host ?? ""} onChange={(event) => update("host", event.target.value)} placeholder="localhost" />
            </div>
            <div className="grid grid-cols-[120px_1fr] items-center gap-3">
              <label className="text-xs font-medium">端口</label>
              <Input type="number" min={1} max={65535} value={form.port ?? ""} onChange={(event) => update("port", Number(event.target.value))} className="max-w-[180px]" />
            </div>
            <div className="grid grid-cols-[120px_1fr] items-center gap-3">
              <label className="text-xs font-medium">数据库名称 <span className="text-danger">*</span></label>
              <Input value={form.database} onChange={(event) => update("database", event.target.value)} placeholder="database_name" />
            </div>
            <div className="grid grid-cols-[120px_1fr] items-center gap-3">
              <label className="text-xs font-medium">用户名</label>
              <Input value={form.username ?? ""} onChange={(event) => update("username", event.target.value)} autoComplete="username" />
            </div>
            <div className="grid grid-cols-[120px_1fr] items-center gap-3">
              <label className="text-xs font-medium">密码</label>
              <div className="relative">
                <KeyRound className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  type="password"
                  value={form.password ?? ""}
                  onChange={(event) => update("password", event.target.value)}
                  placeholder={connection?.has_password ? "已保存，留空保持不变" : "输入密码"}
                  className="pl-8"
                  autoComplete="new-password"
                />
              </div>
            </div>
            <div className="grid grid-cols-[120px_1fr] items-center gap-3">
              <label className="text-xs font-medium">SSL 模式</label>
              <Select value={form.ssl_mode ?? "prefer"} onChange={(event) => update("ssl_mode", event.target.value)} className="max-w-[200px]">
                <option value="prefer">Prefer</option>
                <option value="disable">Disable</option>
                <option value="require">Require</option>
                <option value="verify-ca">Verify CA</option>
                <option value="verify-full">Verify Full</option>
              </Select>
            </div>
          </>
        )}

        <div className="grid grid-cols-[120px_1fr] items-center gap-3">
          <label className="text-xs font-medium">连接超时</label>
          <div className="flex items-center gap-2">
            <Input type="number" min={1} max={120} value={form.connect_timeout_secs ?? 10} onChange={(event) => update("connect_timeout_secs", Number(event.target.value))} className="max-w-[100px]" />
            <span className="text-xs text-muted-foreground">秒</span>
          </div>
        </div>
        <div className="grid grid-cols-[120px_1fr] items-center gap-3">
          <label className="text-xs font-medium">只读连接</label>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            <input type="checkbox" checked={form.readonly ?? false} onChange={(event) => update("readonly", event.target.checked)} className="accent-[var(--primary)]" />
            禁止执行修改性和高风险 SQL
          </label>
        </div>

        {!isTauri() && (
          <div className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
            浏览器预览无法连接数据库。请运行 <code className="font-mono">npm run tauri dev</code>。
          </div>
        )}
        {error && <div className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">{error}</div>}
        {testResult && (
          <div className={`flex items-start gap-2 rounded-md border px-3 py-2 text-xs ${testResult.success ? "border-success/30 bg-success-soft text-success" : "border-danger/30 bg-danger-soft text-danger"}`}>
            {testResult.success ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5" /> : <XCircle className="mt-0.5 h-3.5 w-3.5" />}
            <div>
              <div className="font-medium">{testResult.success ? "连接成功" : "连接失败"}</div>
              <div className="mt-0.5 opacity-90">{testResult.message}</div>
              {testResult.version && <Badge className="mt-2 border-current/20 bg-transparent">{testResult.version}</Badge>}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

