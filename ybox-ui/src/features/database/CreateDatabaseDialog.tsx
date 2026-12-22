import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Database, LoaderCircle } from "lucide-react";
import { toast } from "sonner";
import { cn, errorMessage } from "@/lib/utils";
import { api } from "@/services/tauri";
import type { SavedConnection } from "@/types/domain";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";

const charsets = ["utf8mb4", "utf8mb3", "latin1", "gbk"];

const collationsByCharset: Record<string, string[]> = {
  utf8mb4: ["utf8mb4_unicode_ci", "utf8mb4_general_ci", "utf8mb4_0900_ai_ci", "utf8mb4_bin"],
  utf8mb3: ["utf8_general_ci", "utf8_unicode_ci", "utf8_bin"],
  latin1: ["latin1_swedish_ci", "latin1_general_ci", "latin1_bin"],
  gbk: ["gbk_chinese_ci", "gbk_bin"],
};

type Tab = "basic" | "preview";

export function CreateDatabaseDialog({
  open,
  onOpenChange,
  connectionId,
  connection,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connectionId: string;
  connection?: SavedConnection;
  onCreated?: (name: string) => void;
}) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>("basic");
  const [name, setName] = useState("");
  const [charset, setCharset] = useState("");
  const [collation, setCollation] = useState("");
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);

  const databaseType = connection?.database_type ?? "mysql";
  const isMysql = databaseType === "mysql" || databaseType === "mariadb";
  const isPostgres = databaseType === "postgres";
  const isSqlServer = databaseType === "sqlserver";
  const isOracle = databaseType === "oracle";
  const isSqlite = databaseType === "sqlite";
  const isMongo = databaseType === "mongodb";

  useEffect(() => {
    if (!open) return;
    setTab("basic");
    setName("");
    setCharset("");
    setCollation("");
    setTouched(false);
    setSaving(false);
  }, [open, connectionId]);

  const trimmed = name.trim();
  const validationError = useMemo(() => {
    if (!trimmed) return "请填写数据库名。";
    if (/[\u0000-\u001f\u007f]/.test(trimmed)) return "数据库名不能包含控制字符。";
    if (isSqlite) return "SQLite 不支持通过 SQL 新建数据库。";
    if (isOracle) return "Oracle 不支持通过 SQL 新建数据库，请连接目标服务。";
    if (isMongo) return "MongoDB 数据库会在首次写入集合时自动创建。";
    if (isMysql || isSqlServer) {
      const limit = isSqlServer ? 128 : 64;
      if (Array.from(trimmed).length > limit) return `数据库名不能超过 ${limit} 个字符。`;
      if (isMysql && /[\\/.]/.test(trimmed)) return "数据库名不能包含 /、\\ 或 .。";
    }
    if (isPostgres && new TextEncoder().encode(trimmed).length > 63) {
      return "数据库名不能超过 63 个字节。";
    }
    return "";
  }, [isMongo, isMysql, isOracle, isPostgres, isSqlite, isSqlServer, trimmed]);

  const valid = !validationError;

  const sqlPreview = useMemo(() => {
    if (!valid) return "";
    const quote = isMysql ? "`" : isSqlServer ? "" : "\"";
    const identifier = isSqlServer
      ? `[${trimmed.replaceAll("]", "]]")}]`
      : `${quote}${trimmed.replaceAll(quote, quote + quote)}${quote}`;
    let sql = `CREATE DATABASE ${identifier}`;
    if (isMysql && charset) sql += ` CHARACTER SET ${charset}`;
    if (isMysql && collation) sql += ` COLLATE ${collation}`;
    return `${sql};`;
  }, [charset, collation, isMysql, isSqlServer, trimmed, valid]);

  const collationOptions = collationsByCharset[charset] ?? [];

  const submit = async () => {
    if (!valid || saving) return;
    setTouched(true);
    setSaving(true);
    try {
      await api.createDatabase({
        connection_id: connectionId,
        name: trimmed,
        charset: isMysql && charset ? charset : undefined,
        collation: isMysql && collation ? collation : undefined,
      });
      toast.success(`数据库 ${trimmed} 已创建`);
      await queryClient.invalidateQueries({ queryKey: ["databases", connectionId] });
      onOpenChange(false);
      onCreated?.(trimmed);
    } catch (error) {
      toast.error("创建数据库失败", { description: errorMessage(error) });
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <Modal
      open
      onOpenChange={(next) => { if (!saving) onOpenChange(next); }}
      title="新建数据库"
      description="设置数据库名称与字符选项，切到 SQL 预览确认后创建。"
      className="max-w-[460px]"
      footer={<>
        <Button variant="ghost" disabled={saving} onClick={() => onOpenChange(false)}>取消</Button>
        <Button variant="default" disabled={saving || !valid} onClick={() => void submit()}>
          {saving && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
          创建数据库
        </Button>
      </>}
    >
      <div className="mb-4 flex items-center gap-5 border-b border-border">
        {([["basic", "基本设置"], ["preview", "SQL 预览"]] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            aria-current={tab === id ? "page" : undefined}
            className={cn(
              "-mb-px border-b-2 px-0.5 pb-2 text-xs transition-colors",
              tab === id ? "border-primary font-semibold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "basic" ? (
        <div className="space-y-4">
          <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-3">
            <label htmlFor="create-database-name" className="text-xs font-medium">数据库名 <span className="text-danger">*</span></label>
            <div className="min-w-0">
              <Input
                id="create-database-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                onBlur={() => setTouched(true)}
                placeholder="database_name"
                autoFocus
                aria-invalid={Boolean(touched && validationError)}
                className={cn("font-mono", touched && validationError && "border-danger/60 focus:border-danger")}
              />
              {touched && validationError && <p className="mt-1 text-[11px] text-danger" role="alert">{validationError}</p>}
            </div>
          </div>

          {isMysql && (
            <>
              <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-3">
                <label htmlFor="create-database-charset" className="text-xs font-medium">字符集</label>
                <Select
                  id="create-database-charset"
                  aria-label="字符集"
                  value={charset}
                  onChange={(event) => { setCharset(event.target.value); setCollation(""); }}
                >
                  <option value="">默认（跟随服务器）</option>
                  {charsets.map((value) => <option key={value} value={value}>{value}</option>)}
                </Select>
              </div>
              <div className="grid grid-cols-[88px_minmax(0,1fr)] items-center gap-3">
                <label htmlFor="create-database-collation" className="text-xs font-medium">排序规则</label>
                <Select
                  id="create-database-collation"
                  aria-label="排序规则"
                  value={collation}
                  disabled={!charset}
                  onChange={(event) => setCollation(event.target.value)}
                >
                  <option value="">默认</option>
                  {collationOptions.map((value) => <option key={value} value={value}>{value}</option>)}
                </Select>
              </div>
            </>
          )}

          {isPostgres && (
            <p className="rounded-lg border border-border bg-panel-subtle px-3 py-2.5 text-[11px] leading-5 text-muted-foreground">
              PostgreSQL 将使用服务器默认模板与编码创建数据库。
            </p>
          )}
          {isSqlServer && (
            <p className="rounded-lg border border-border bg-panel-subtle px-3 py-2.5 text-[11px] leading-5 text-muted-foreground">
              SQL Server 将使用实例默认排序规则创建数据库。
            </p>
          )}

          {(isSqlite || isOracle || isMongo) && (
            <p className="rounded-lg border border-warning/30 bg-warning-soft px-3 py-2.5 text-[11px] leading-5 text-warning">
              {isSqlite
                ? "SQLite 数据库对应本地文件，不支持通过 SQL 新建数据库。"
                : isOracle
                  ? "Oracle 不支持通过 SQL 新建数据库，请连接目标服务。"
                  : "MongoDB 数据库会在首次写入集合时自动创建。"}
            </p>
          )}

          <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
            <Database className="h-3 w-3" />将在连接 {connection?.name ?? connectionId} 上创建数据库。
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {valid ? (
            <>
              <pre className="overflow-x-auto rounded-lg border border-border bg-panel-subtle p-4 font-mono text-xs leading-6">{sqlPreview}</pre>
              <p className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-xs text-warning">确认后将在真实服务器上执行以上 CREATE DATABASE 语句。</p>
            </>
          ) : (
            <div className="rounded-lg border border-dashed border-border bg-panel-subtle p-4 text-xs leading-5 text-muted-foreground">
              {trimmed
                ? `当前输入无法生成 SQL：${validationError}`
                : "请先在“基本设置”中填写有效的数据库名，这里会生成真实的 CREATE DATABASE 语句预览。"}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
