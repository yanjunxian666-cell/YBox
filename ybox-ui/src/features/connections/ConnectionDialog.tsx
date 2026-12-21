import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as Tabs from "@radix-ui/react-tabs";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FolderInput,
  KeyRound,
  Link2,
  LoaderCircle,
  Monitor,
  Network,
  PlugZap,
  ShieldAlert,
  Waypoints,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { api, isTauri, pickSqliteFile } from "@/services/tauri";
import { useWorkspace } from "@/stores/workspace";
import type {
  ConnectionInput,
  ConnectionTestResult,
  DatabaseType,
  SavedConnection,
} from "@/types/domain";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { Input, PasswordInput, Select } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { databaseMeta } from "./connection-catalog";
import { parseConnectionUri } from "./connection-uri";
import { parseRedisUri, type Session as RedisSession } from "@/features/redis/redis-api";
import { RedisDialog } from "@/features/redis/RedisDialog";
import { ConnectionTypePicker } from "./ConnectionTypePicker";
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

interface ConnectionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connection?: SavedConnection | null;
  defaultGroupName?: string;
  initialType?: DatabaseType;
  onConnected?: () => void;
  onRedis?: (session?: RedisSession | null) => void;
}

export function ConnectionDialog({ open, ...props }: ConnectionDialogProps) {
  if (!open) return null;
  return <ConnectionWizard key={props.connection?.id ?? props.initialType ?? "new"} {...props} />;
}

function ConnectionWizard({
  onOpenChange,
  connection,
  defaultGroupName,
  initialType,
  onConnected,
  onRedis,
}: Omit<ConnectionDialogProps, "open">) {
  const queryClient = useQueryClient();
  const setConnection = useWorkspace((state) => state.setConnection);
  const defaultReadonly = useWorkspace((state) => state.defaultReadonly);
  const [step, setStep] = useState<"type" | "details">(connection || initialType ? "details" : "type");
  const [importedRedis, setImportedRedis] = useState<ReturnType<typeof parseRedisUri>>();
  const [redis, setRedis] = useState(false);
  const [selectedType, setSelectedType] = useState<DatabaseType>(connection?.database_type ?? initialType ?? "mysql");
  const [form, setForm] = useState<ConnectionInput>(() => {
    if (!connection) {
      return { ...emptyForm(selectedType), group_name: defaultGroupName ?? "", readonly: defaultReadonly };
    }
    const meta = databaseMeta[connection.database_type];
    return {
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
    };
  });
  const [ssh, setSsh] = useState<SshForm>(emptySsh);
  const [tab, setTab] = useState<"general" | "ssh">("general");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [uriOpen, setUriOpen] = useState(false);
  const [uri, setUri] = useState("");
  const [uriError, setUriError] = useState("");
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [error, setError] = useState("");

  const update = <Key extends keyof ConnectionInput>(key: Key, value: ConnectionInput[Key]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setTestResult(null);
    setError("");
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
      if (/^rediss?:\/\//i.test(uri.trim())) {
        const imported = parseRedisUri(uri);
        imported.profile.readonly = defaultReadonly;
        setImportedRedis(imported);
        setUri("");
        setRedis(true);
        setStep("details");
        return;
      }
      const parsed = parseConnectionUri(uri);
      setForm({ ...parsed, name: parsed.name || databaseMeta[parsed.database_type].label });
      setRedis(false);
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
        onConnected?.();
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

  if (redis && step === "details") return <RedisDialog initial={importedRedis?.profile} initialPassword={importedRedis?.password} close={() => onOpenChange(false)}
    back={() => { setImportedRedis(undefined); setStep("type"); }} connected={(session) => onRedis?.(session)} />;

  const isSqlite = form.database_type === "sqlite";
  const typeLabel = databaseMeta[form.database_type].label;
  const valid = requiredFieldsValid(form);
  const sshBlocked = ssh.enabled;
  const actionDisabled = testing || saving || !valid || sshBlocked;

  return (
    <Modal
      open
      blurBackdrop={false}
      onOpenChange={onOpenChange}
      title={step === "type" ? "新建连接" : `${connection ? "编辑" : "新建"} ${typeLabel} 连接`}
      description={
        step === "type"
          ? "选择要连接的数据库类型。"
          : sshBlocked
            ? "SSH 隧道尚未实现，关闭隧道后才能保存或测试连接。"
            : "连接配置保存在当前设备，密码通过系统凭据管理器存储。"
      }
      className="ybox-connection-dialog max-w-[660px]"
      footer={
        step === "type" ? (
          <div className="ybox-connection-footer">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>取消</Button>
            <Button variant="default" onClick={() => redis ? setStep("details") : beginDetails()}>
              下一步
              <ChevronRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        ) : (
          <div className="ybox-connection-footer">
            <Button variant="ghost" onClick={() => connection ? onOpenChange(false) : setStep("type")} disabled={saving}>
              {!connection && <ChevronLeft className="h-3.5 w-3.5" />}
              {connection ? "取消" : "上一步"}
            </Button>
            <div className="ybox-connection-footer__actions">
              <Button
                onClick={test}
                disabled={actionDisabled}
                title={sshBlocked ? "关闭 SSH 隧道后才能测试连接" : undefined}
              >
                {testing ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <PlugZap className="h-3.5 w-3.5" />}
                测试连接
              </Button>
              <Button
                variant="default"
                onClick={submit}
                disabled={actionDisabled}
                title={sshBlocked ? "关闭 SSH 隧道后才能保存连接" : undefined}
              >
                {saving && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
                {saving ? "保存中…" : connection ? "保存修改" : "保存并连接"}
              </Button>
            </div>
          </div>
        )
      }
    >
      {step === "type" ? (
        <div className="ybox-connection-step-panel">
          <ConnectionTypePicker onSelect={type => {
            setRedis(type === "redis");
            if (type !== "redis") setSelectedType(type);
          }} selected={redis ? "redis" : selectedType} />
          <div className={cn("ybox-connection-uri", uriOpen && "is-open")}>
            <button
              type="button"
              onClick={() => setUriOpen((value) => !value)}
              className="ybox-connection-uri__trigger"
              aria-expanded={uriOpen}
            >
              <span className="ybox-connection-uri__icon"><Link2 className="h-4 w-4" /></span>
              <span className="ybox-connection-uri__text">
                <span className="ybox-connection-uri__title">通过 URI 导入连接</span>
                <span className="ybox-connection-uri__hint">支持 mysql://、postgres://、sqlite://、redis://、rediss://</span>
              </span>
              <ChevronRight className="ybox-connection-uri__chevron h-3.5 w-3.5" />
            </button>
            {uriOpen && (
              <div className="ybox-connection-uri__panel">
                <div className="flex min-w-0 gap-2">
                  <Input
                    aria-label="连接 URI"
                    value={uri}
                    onChange={(event) => { setUri(event.target.value); setUriError(""); }}
                    placeholder="mysql://user:password@localhost:3306/database"
                    className="h-9 min-w-0 font-mono text-xs"
                    onKeyDown={(event) => { if (event.key === "Enter") submitUri(); }}
                    autoFocus
                  />
                  <Button className="h-9" variant="default" onClick={submitUri} disabled={!uri.trim()}>解析 URI</Button>
                </div>
                {uriError && <p role="alert" className="text-xs text-danger">{uriError}</p>}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="ybox-connection-step-panel">
          <Tabs.Root className="ybox-connection-step-panel" value={tab} onValueChange={(value) => setTab(value as typeof tab)}>
            <Tabs.List className="ybox-connection-tabs" aria-label="连接设置">
              <Tabs.Trigger className="ybox-connection-tab" value="general">常规</Tabs.Trigger>
              <Tabs.Trigger className="ybox-connection-tab" value="ssh">
                SSH <span className="ybox-connection-tab__badge">预览</span>
              </Tabs.Trigger>
            </Tabs.List>

            <Tabs.Content value="general" className="ybox-connection-form ybox-connection-form--grid">
              <div className="ybox-connection-field ybox-connection-field--full">
                <label htmlFor="connection-name">连接名称</label>
                <Input
                  id="connection-name"
                  value={form.name}
                  onChange={(event) => update("name", event.target.value)}
                  placeholder={typeLabel}
                  autoFocus
                />
              </div>

              {isSqlite ? (
                <div className="ybox-connection-field ybox-connection-field--full">
                  <label htmlFor="sqlite-file">数据库文件</label>
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <Input
                        id="sqlite-file"
                        value={form.database}
                        onChange={(event) => update("database", event.target.value)}
                        placeholder="选择 .db / .sqlite 文件"
                        className="min-w-0 font-mono"
                      />
                      <Button onClick={chooseSqlite} className="h-9"><FolderInput className="h-4 w-4" />浏览</Button>
                    </div>
                    <p className="ybox-connection-helper">选择本机已有的 SQLite 数据库文件。</p>
                  </div>
                </div>
              ) : (
                <>
                  <div className="ybox-connection-address ybox-connection-field--full">
                    <div className="ybox-connection-field">
                      <label htmlFor="connection-host">主机</label>
                      <Input
                        id="connection-host"
                        value={form.host ?? ""}
                        onChange={(event) => update("host", event.target.value)}
                        placeholder="127.0.0.1"
                      />
                    </div>
                    <div className="ybox-connection-field">
                      <label htmlFor="connection-port">端口</label>
                      <Input
                        id="connection-port"
                        value={form.port ?? ""}
                        onChange={(event) => update("port", event.target.value ? Number(event.target.value) : undefined)}
                        type="number"
                        min={1}
                        max={65535}
                        className="font-mono"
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
                    <PasswordInput
                      id="connection-password"
                      icon={<KeyRound className="h-3.5 w-3.5" />}
                      value={form.password ?? ""}
                      onChange={(event) => update("password", event.target.value)}
                      placeholder={connection?.has_password ? "已保存，留空保持不变" : "输入密码"}
                      autoComplete="new-password"
                    />
                  </div>
                  <div className="ybox-connection-field ybox-connection-field--full">
                    <label htmlFor="connection-database">默认数据库 <span className="ybox-connection-optional">可选</span></label>
                    <Input
                      id="connection-database"
                      value={form.database}
                      onChange={(event) => update("database", event.target.value)}
                      placeholder="留空可在连接后从侧栏选择数据库"
                    />
                  </div>
                </>
              )}

              <details
                className="ybox-connection-advanced ybox-connection-field--full"
                open={showAdvanced}
                onToggle={(event) => setShowAdvanced(event.currentTarget.open)}
              >
                <summary><ChevronRight className="h-3 w-3 transition-transform" />高级选项</summary>
                <div className="ybox-connection-form ybox-connection-form--grid">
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
                  <div className="ybox-connection-field ybox-connection-field--full">
                    <label className="ybox-connection-check">
                      <input
                        type="checkbox"
                        checked={form.readonly ?? false}
                        onChange={(event) => update("readonly", event.target.checked)}
                      />
                      只读连接，禁止执行修改性和高风险 SQL
                    </label>
                  </div>
                </div>
              </details>
            </Tabs.Content>
            <Tabs.Content value="ssh" className="ybox-connection-form">
              <div className="ybox-connection-path" aria-label="连接路径：本机、SSH 隧道、数据库">
                <div className="ybox-connection-path__node is-active">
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

              <div className="ybox-connection-notice ybox-connection-notice--warning">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="ybox-connection-notice__body">
                  <div className="ybox-connection-notice__title">SSH 隧道尚未实现</div>
                  <p>当前版本只保留配置界面预览。启用后不能测试或保存连接，请使用直连或自行配置系统端口转发。</p>
                </div>
              </div>

              <label className="ybox-connection-check ybox-connection-check--emphasis">
                <input
                  type="checkbox"
                  checked={ssh.enabled}
                  onChange={(event) => setSsh((current) => ({ ...current, enabled: event.target.checked }))}
                />
                使用 SSH 隧道
              </label>

              <fieldset disabled={!ssh.enabled} className="ybox-connection-form ybox-connection-form--grid ybox-connection-form--nested disabled:opacity-55">
                <div className="ybox-connection-field">
                  <label htmlFor="ssh-host">主机</label>
                  <div className="ybox-connection-inline">
                    <Input
                      id="ssh-host"
                      value={ssh.host}
                      onChange={(event) => setSsh((current) => ({ ...current, host: event.target.value }))}
                      placeholder="SSH 服务器 IP 或域名"
                    />
                    <span className="ybox-connection-port-sep">:</span>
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
                    <PasswordInput
                      id="ssh-password"
                      icon={<KeyRound className="h-3.5 w-3.5" />}
                      value={ssh.password}
                      onChange={(event) => setSsh((current) => ({ ...current, password: event.target.value }))}
                      placeholder="请输入 SSH 密码"
                      visibilityLabel="SSH 密码"
                      autoComplete="new-password"
                    />
                  </div>
                )}
                <label className="ybox-connection-check ybox-connection-field--full">
                  <input
                    type="checkbox"
                    checked={ssh.savePassword}
                    onChange={(event) => setSsh((current) => ({ ...current, savePassword: event.target.checked }))}
                  />
                  保存密码
                </label>
              </fieldset>
            </Tabs.Content>
          </Tabs.Root>

          {!isTauri() && (
            <div className="ybox-connection-notice ybox-connection-notice--warning">
              <Monitor className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="ybox-connection-notice__body">
                浏览器预览无法连接数据库。请运行 <code className="font-mono">npm run tauri dev</code>。
              </div>
            </div>
          )}
          {error && (
            <div role="alert" className="ybox-connection-notice ybox-connection-notice--danger">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <div className="ybox-connection-notice__body">{error}</div>
            </div>
          )}
          {testResult && (
            <div
              role="status"
              className={cn(
                "ybox-connection-notice",
                testResult.success
                  ? "ybox-connection-notice--success"
                  : "ybox-connection-notice--danger",
              )}
            >
              {testResult.success ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0" />}
              <div className="ybox-connection-notice__body">
                <div className="ybox-connection-notice__title">
                  {testResult.success
                    ? `连接成功，${typeLabel} 版本: ${testResult.version ?? "未知"}`
                    : "连接失败"}
                </div>
                <p>{testResult.message}</p>
              </div>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
