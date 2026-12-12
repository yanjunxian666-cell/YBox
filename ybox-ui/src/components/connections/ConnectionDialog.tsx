import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  ChevronRight,
  Eye,
  EyeOff,
  FolderInput,
  KeyRound,
  LoaderCircle,
  Monitor,
  Network,
  PlugZap,
  ShieldAlert,
  Waypoints,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { api, isTauri, pickSqliteFile } from "../../services/tauri";
import { useWorkspace } from "../../stores/workspace";
import type {
  ConnectionInput,
  ConnectionTestResult,
  DatabaseType,
  SavedConnection,
} from "../../types/domain";
import { cn } from "../../lib/utils";
import { Button } from "../ui/Button";
import { Input, Select } from "../ui/Input";
import { Modal } from "../ui/Modal";
import { databaseMeta, findConnectionType } from "./connection-catalog";
import { parseConnectionUri } from "./connection-uri";
import {
  ConnectionTypeIcon,
  ConnectionTypePicker,
  TypeChangeButton,
} from "./ConnectionTypePicker";
import "./connection-wizard.css";

interface SshForm {
  enabled: boolean;
  host: string;
  port: number;
  username: string;
  authMethod: "password" | "agent";
  password: string;
  savePassword: boolean;
}

const emptySsh: SshForm = {
  enabled: false,
  host: "",
  port: 22,
  username: "root",
  authMethod: "password",
  password: "",
  savePassword: true,
};

function emptyForm(databaseType: DatabaseType): ConnectionInput {
  const meta = databaseMeta[databaseType];
  return {
    name: "",
    group_name: "",
    database_type: databaseType,
    host: databaseType === "sqlite" ? "" : "127.0.0.1",
    port: meta.port || undefined,
    database: "",
    username: meta.user,
    password: "",
    ssl_mode: "prefer",
    connect_timeout_secs: 10,
    readonly: false,
  };
}

function requiredFieldsValid(form: ConnectionInput): boolean {
  if (!form.name.trim()) return false;
  if (form.database_type === "sqlite") return Boolean(form.database.trim());
  return Boolean(form.host?.trim() && form.username?.trim() && form.port && form.port > 0);
}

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
  const [step, setStep] = useState<"type" | "details">("type");
  const [selectedType, setSelectedType] = useState<DatabaseType>("mysql");
  const [form, setForm] = useState<ConnectionInput>(emptyForm("mysql"));
  const [ssh, setSsh] = useState<SshForm>(emptySsh);
  const [tab, setTab] = useState<"general" | "ssh">("general");
  const [showPassword, setShowPassword] = useState(false);
  const [showSshPassword, setShowSshPassword] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [uriOpen, setUriOpen] = useState(false);
  const [uri, setUri] = useState("");
  const [uriError, setUriError] = useState("");
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    setError("");
    setTestResult(null);
    setSsh(emptySsh);
    setUri("");
    setUriError("");
    setUriOpen(false);
    setShowAdvanced(false);
    setShowPassword(false);
    setShowSshPassword(false);
    if (connection) {
      const meta = databaseMeta[connection.database_type];
      setSelectedType(connection.database_type);
      setForm({
        id: connection.id,
        name: connection.name,
        group_name: connection.group_name ?? "",
        database_type: connection.database_type,
        host: connection.host ?? (connection.database_type === "sqlite" ? "" : "127.0.0.1"),
        port: connection.port ?? meta.port,
        database: connection.database,
        username: connection.username ?? meta.user,
        password: "",
        ssl_mode: connection.ssl_mode ?? "prefer",
        connect_timeout_secs: connection.connect_timeout_secs ?? 10,
        readonly: connection.readonly,
      });
      setStep("details");
      setTab("general");
    } else {
      setForm({
        ...emptyForm("mysql"),
        group_name: defaultGroupName ?? "",
        readonly: defaultReadonly,
      });
      setSelectedType("mysql");
      setStep("type");
      setTab("general");
    }
  }, [open, connection, defaultGroupName, defaultReadonly]);

  const update = <Key extends keyof ConnectionInput>(key: Key, value: ConnectionInput[Key]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setTestResult(null);
    setError("");
  };

  const selectType = (databaseType: DatabaseType) => {
    setSelectedType(databaseType);
    setTestResult(null);
    setError("");
    setForm((current) => ({
      ...emptyForm(databaseType),
      id: current.id,
      name: current.name,
      group_name: current.group_name,
      readonly: current.readonly,
      database: databaseType === current.database_type ? current.database : "",
    }));
  };

  const beginDetails = (databaseType = selectedType) => {
    setSelectedType(databaseType);
    setForm((current) => {
      if (current.database_type === databaseType && (current.name || current.database || current.host)) {
        return { ...current, database_type: databaseType };
      }
      return {
        ...emptyForm(databaseType),
        group_name: current.group_name || defaultGroupName || "",
        readonly: current.readonly ?? defaultReadonly,
      };
    });
    setStep("details");
    setTab("general");
    setError("");
    setTestResult(null);
  };

  const submitUri = () => {
    setUriError("");
    try {
      const parsed = parseConnectionUri(uri);
      setForm({ ...parsed, name: parsed.name || databaseMeta[parsed.database_type].label });
      setSelectedType(parsed.database_type);
      setStep("details");
      setTab("general");
      setError("");
      setTestResult(null);
    } catch (reason) {
      setUriError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  const chooseSqlite = async () => {
    try {
      const path = await pickSqliteFile();
      if (!path) return;
      const basename = path.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, "") || "SQLite";
      setForm((current) => ({ ...current, database: path, name: current.name || basename }));
      setTestResult(null);
      setError("");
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
      setTestResult({
        success: false,
        message: reason instanceof Error ? reason.message : String(reason),
      });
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
  const typeEntry = findConnectionType(form.database_type)!;
  const typeLabel = databaseMeta[form.database_type].label;
  const valid = requiredFieldsValid(form);
  const sshBlocked = ssh.enabled;
  const actionDisabled = testing || saving || !valid || sshBlocked;

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={step === "type" ? "新建连接" : `${connection ? "编辑" : "新建"} ${typeLabel} 连接`}
      description={
        step === "type"
          ? "选择一个连接类型"
          : sshBlocked
            ? "SSH 隧道尚未实现，关闭隧道后才能保存或测试连接。"
            : "连接信息保存在本机，密码由系统安全存储保护。"
      }
      className="max-w-[680px]"
      footer={
        step === "type" ? (
          <>
            <Button variant="ghost" onClick={() => onOpenChange(false)}>取消</Button>
            <Button
              variant="default"
              onClick={() => beginDetails()}
              className="bg-[#20252e] text-white hover:bg-[#303640] dark:bg-primary dark:text-primary-foreground"
            >
              下一步 <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={() => connection ? onOpenChange(false) : setStep("type")} disabled={saving}>
              {connection ? "取消" : "上一步"}
            </Button>
            <Button onClick={test} disabled={actionDisabled}>
              {testing ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
              测试连接
            </Button>
            <Button
              variant="default"
              onClick={submit}
              disabled={actionDisabled}
              className="bg-[#20252e] text-white hover:bg-[#303640] dark:bg-primary dark:text-primary-foreground"
            >
              {saving && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
              {saving ? "保存中…" : "保存"}
            </Button>
          </>
        )
      }
    >
      {step === "type" ? (
        <div className="space-y-4">
          <ConnectionTypePicker onSelect={setSelectedType} selected={selectedType} />
          <div className="ybox-connection-uri">
            <button
              type="button"
              onClick={() => setUriOpen((value) => !value)}
              className="inline-flex items-center gap-1.5 text-primary hover:underline"
            >
              <Waypoints className="h-3.5 w-3.5" />
              通过 URI 新建连接...
              <ChevronRight className={cn("h-3 w-3 transition-transform", uriOpen && "rotate-90")} />
            </button>
            <span>支持 mysql://、postgres://、sqlite://</span>
          </div>
          {uriOpen && (
            <div className="space-y-2 rounded-lg border border-border bg-panel-subtle p-3">
              <Input
                value={uri}
                onChange={(event) => { setUri(event.target.value); setUriError(""); }}
                placeholder="mysql://user:password@localhost:3306/database"
                className="font-mono text-[11px]"
                onKeyDown={(event) => { if (event.key === "Enter") submitUri(); }}
                autoFocus
              />
              {uriError && <p className="text-xs text-danger">{uriError}</p>}
              <div className="flex justify-end">
                <Button size="sm" onClick={submitUri} disabled={!uri.trim()}>解析 URI</Button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <ConnectionTypeIcon entry={typeEntry} size="sm" />
            <span className="text-xs text-muted-foreground">{typeLabel}</span>
            <span className="text-muted-foreground">·</span>
            <TypeChangeButton databaseType={form.database_type} onChange={selectType} />
          </div>

          <div className="flex h-9 items-center gap-1 border-b border-border">
            {([
              ["general", "常规"],
              ["ssh", "SSH"],
            ] as const).map(([value, label]) => (
              <button
                key={value}
                type="button"
                onClick={() => setTab(value)}
                className={cn(
                  "relative h-full px-3 text-xs transition-colors",
                  tab === value ? "font-medium text-foreground after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:bg-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === "general" ? (
            <div className="space-y-3.5">
              <div className="ybox-connection-field">
                <label htmlFor="connection-name">名称</label>
                <Input
                  id="connection-name"
                  value={form.name}
                  onChange={(event) => update("name", event.target.value)}
                  placeholder={typeLabel}
                  autoFocus
                />
              </div>

              {isSqlite ? (
                <div className="ybox-connection-field items-start">
                  <label htmlFor="sqlite-file" className="pt-2">数据库文件</label>
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <Input
                        id="sqlite-file"
                        value={form.database}
                        onChange={(event) => update("database", event.target.value)}
                        placeholder="选择 .db / .sqlite 文件"
                        className="font-mono text-[11px]"
                      />
                      <Button onClick={chooseSqlite}><FolderInput className="h-3.5 w-3.5" />浏览</Button>
                    </div>
                    <p className="text-[11px] text-muted-foreground">选择本机已有的 SQLite 数据库文件。</p>
                  </div>
                </div>
              ) : (
                <>
                  <div className="ybox-connection-field">
                    <label htmlFor="connection-host">主机</label>
                    <div className="flex items-center gap-2">
                      <Input
                        id="connection-host"
                        value={form.host ?? ""}
                        onChange={(event) => update("host", event.target.value)}
                        placeholder="127.0.0.1"
                      />
                      <span className="text-muted-foreground">:</span>
                      <Input
                        aria-label="端口"
                        value={form.port ?? ""}
                        onChange={(event) => update("port", event.target.value ? Number(event.target.value) : undefined)}
                        type="number"
                        min={1}
                        max={65535}
                        className="w-24 text-center font-mono"
                      />
                    </div>
                  </div>
                  <div className="ybox-connection-field">
                    <label htmlFor="connection-user">用户名</label>
                    <Input
                      id="connection-user"
                      value={form.username ?? ""}
                      onChange={(event) => update("username", event.target.value)}
                      autoComplete="username"
                    />
                  </div>
                  <div className="ybox-connection-field">
                    <label htmlFor="connection-password">密码</label>
                    <div className="relative">
                      <KeyRound className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
                      <Input
                        id="connection-password"
                        type={showPassword ? "text" : "password"}
                        value={form.password ?? ""}
                        onChange={(event) => update("password", event.target.value)}
                        placeholder={connection?.has_password ? "已保存，留空保持不变" : "输入密码"}
                        className="pl-8 pr-9"
                        autoComplete="new-password"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((value) => !value)}
                        className="absolute right-2 top-1.5 rounded p-1 text-muted-foreground hover:text-foreground"
                        aria-label={showPassword ? "隐藏密码" : "显示密码"}
                      >
                        {showPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>
                  <div className="ybox-connection-field">
                    <label htmlFor="connection-database">默认库</label>
                    <div>
                      <Input
                        id="connection-database"
                        value={form.database}
                        onChange={(event) => update("database", event.target.value)}
                        placeholder="可选，留空则连接后选择数据库"
                      />
                      <p className="mt-1 text-[10px] text-muted-foreground">可选。连接成功后可在左侧切换数据库。</p>
                    </div>
                  </div>
                </>
              )}

              <details
                className="ybox-connection-advanced border-t border-border pt-3"
                open={showAdvanced}
                onToggle={(event) => setShowAdvanced(event.currentTarget.open)}
              >
                <summary><ChevronRight className="h-3 w-3 transition-transform" />高级选项</summary>
                <div className="mt-4 space-y-3.5">
                  <div className="ybox-connection-field">
                    <label htmlFor="connection-group">连接分组</label>
                    <Input
                      id="connection-group"
                      value={form.group_name ?? ""}
                      onChange={(event) => update("group_name", event.target.value)}
                      placeholder="例如：项目 / 生产环境"
                    />
                  </div>
                  {!isSqlite && (
                    <div className="ybox-connection-field">
                      <label htmlFor="connection-ssl">SSL 模式</label>
                      <Select
                        id="connection-ssl"
                        value={form.ssl_mode ?? "prefer"}
                        onChange={(event) => update("ssl_mode", event.target.value)}
                        className="max-w-[220px]"
                      >
                        <option value="prefer">Prefer</option>
                        <option value="disable">Disable</option>
                        <option value="require">Require</option>
                        <option value="verify-ca">Verify CA</option>
                        <option value="verify-full">Verify Full</option>
                      </Select>
                    </div>
                  )}
                  <div className="ybox-connection-field">
                    <label htmlFor="connection-timeout">连接超时</label>
                    <div className="flex items-center gap-2">
                      <Input
                        id="connection-timeout"
                        type="number"
                        min={1}
                        max={120}
                        value={form.connect_timeout_secs ?? 10}
                        onChange={(event) => update("connect_timeout_secs", Number(event.target.value))}
                        className="max-w-[100px]"
                      />
                      <span className="text-xs text-muted-foreground">秒</span>
                    </div>
                  </div>
                  <div className="ybox-connection-field">
                    <span>只读连接</span>
                    <label className="flex items-center gap-2 text-xs text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={form.readonly ?? false}
                        onChange={(event) => update("readonly", event.target.checked)}
                        className="accent-[var(--primary)]"
                      />
                      禁止执行修改性和高风险 SQL
                    </label>
                  </div>
                </div>
              </details>
            </div>
          ) : (
            <div className="space-y-3.5">
              <div className="ybox-connection-path" aria-label="连接路径：本机、SSH 隧道、数据库">
                <div className="ybox-connection-path__node">
                  <span className="ybox-connection-path__node-icon"><Monitor className="h-5 w-5" /></span>
                  <span>本机</span>
                </div>
                <span className="ybox-connection-path__line" />
                <div className={cn("ybox-connection-path__node", ssh.enabled && "is-active")}>
                  <span className="ybox-connection-path__node-icon"><Waypoints className="h-5 w-5" /></span>
                  <span>SSH 隧道</span>
                </div>
                <span className="ybox-connection-path__line" />
                <div className={cn("ybox-connection-path__node", !ssh.enabled && "is-active")}>
                  <span className="ybox-connection-path__node-icon"><Network className="h-5 w-5" /></span>
                  <span>数据库</span>
                </div>
              </div>

              <div className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2.5 text-xs leading-5 text-warning">
                <span className="flex items-center gap-1.5 font-medium"><ShieldAlert className="h-3.5 w-3.5" />SSH 隧道尚未实现</span>
                当前版本只保留配置界面预览。启用后不能测试或保存连接，请使用直连或自行配置系统端口转发。
              </div>

              <label className="flex items-center gap-2 text-xs font-medium">
                <input
                  type="checkbox"
                  checked={ssh.enabled}
                  onChange={(event) => setSsh((current) => ({ ...current, enabled: event.target.checked }))}
                  className="accent-[var(--primary)]"
                />
                使用 SSH 隧道
              </label>

              <div className={cn("space-y-3.5", !ssh.enabled && "pointer-events-none opacity-55")}>
                <div className="ybox-connection-field">
                  <label htmlFor="ssh-host">主机</label>
                  <div className="flex items-center gap-2">
                    <Input
                      id="ssh-host"
                      value={ssh.host}
                      onChange={(event) => setSsh((current) => ({ ...current, host: event.target.value }))}
                      placeholder="SSH 服务器 IP 或域名"
                    />
                    <span className="text-muted-foreground">:</span>
                    <Input
                      aria-label="SSH 端口"
                      type="number"
                      min={1}
                      max={65535}
                      value={ssh.port}
                      onChange={(event) => setSsh((current) => ({ ...current, port: Number(event.target.value) }))}
                      className="w-24 text-center font-mono"
                    />
                  </div>
                </div>
                <div className="ybox-connection-field">
                  <label htmlFor="ssh-user">用户名</label>
                  <Input
                    id="ssh-user"
                    value={ssh.username}
                    onChange={(event) => setSsh((current) => ({ ...current, username: event.target.value }))}
                  />
                </div>
                <div className="ybox-connection-field">
                  <label htmlFor="ssh-auth">验证方法</label>
                  <Select
                    id="ssh-auth"
                    value={ssh.authMethod}
                    onChange={(event) => setSsh((current) => ({ ...current, authMethod: event.target.value as SshForm["authMethod"] }))}
                    className="max-w-[220px]"
                  >
                    <option value="password">密码</option>
                    <option value="agent">SSH Agent</option>
                  </Select>
                </div>
                {ssh.authMethod === "password" && (
                  <div className="ybox-connection-field">
                    <label htmlFor="ssh-password">密码</label>
                    <div className="relative">
                      <Input
                        id="ssh-password"
                        type={showSshPassword ? "text" : "password"}
                        value={ssh.password}
                        onChange={(event) => setSsh((current) => ({ ...current, password: event.target.value }))}
                        placeholder="请输入 SSH 密码"
                        className="pr-9"
                        autoComplete="new-password"
                      />
                      <button
                        type="button"
                        onClick={() => setShowSshPassword((value) => !value)}
                        className="absolute right-2 top-1.5 rounded p-1 text-muted-foreground hover:text-foreground"
                        aria-label={showSshPassword ? "隐藏 SSH 密码" : "显示 SSH 密码"}
                      >
                        {showSshPassword ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>
                )}
                <div className="ybox-connection-field">
                  <span />
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={ssh.savePassword}
                      onChange={(event) => setSsh((current) => ({ ...current, savePassword: event.target.checked }))}
                      className="accent-[var(--primary)]"
                    />
                    保存密码
                  </label>
                </div>
              </div>
            </div>
          )}

          {!isTauri() && (
            <div className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">
              浏览器预览无法连接数据库。请运行 <code className="font-mono">npm run tauri dev</code>。
            </div>
          )}
          {error && <div className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">{error}</div>}
          {testResult && (
            <div
              role="status"
              className={cn(
                "flex items-start gap-2 rounded-md border px-3 py-2 text-xs",
                testResult.success
                  ? "border-success/30 bg-success-soft text-success"
                  : "border-danger/30 bg-danger-soft text-danger",
              )}
            >
              {testResult.success ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5" /> : <XCircle className="mt-0.5 h-3.5 w-3.5" />}
              <div>
                <div className="font-medium">
                  {testResult.success
                    ? `连接成功，${typeLabel} 版本: ${testResult.version ?? "未知"}`
                    : "连接失败"}
                </div>
                <div className="mt-0.5 opacity-90">{testResult.message}</div>
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
