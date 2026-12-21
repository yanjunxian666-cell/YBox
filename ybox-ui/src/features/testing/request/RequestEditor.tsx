import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  ArrowDownToLine, ArrowUp, ArrowDown, Check, ChevronDown, Copy, File, LoaderCircle,
  Plus, Search, Trash2, WrapText, X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { cn, downloadFile } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { Input, PasswordInput, Select, Textarea } from "@/components/ui/Input";
import {
  authTypes, bodyTypes, loadBodyFile, newField, describeHttpResponse, type AuthType, type BodyType, type Field, type Header, type HttpMethod,
  type HttpResponse, type RequestDraft,
} from "./http-client";
import { findResponseMatches, formatResponseJson, parseSetCookieHeaders, tokenizeJson, type JsonTokenKind } from "./request-response";

const sections = [
  { id: "params", label: "参数" },
  { id: "headers", label: "请求头" },
  { id: "body", label: "请求体" },
  { id: "auth", label: "授权" },
  { id: "settings", label: "设置" },
] as const;

export function methodColor(method: HttpMethod) {
  switch (method) {
    case "GET": return "text-emerald-600 dark:text-emerald-400";
    case "POST": return "text-orange-500 dark:text-orange-400";
    case "PUT": return "text-sky-600 dark:text-sky-400";
    case "PATCH": return "text-violet-600 dark:text-violet-400";
    case "DELETE": return "text-rose-600 dark:text-rose-400";
    default: return "text-muted-foreground";
  }
}

export function MethodLabel({ method }: { method: HttpMethod }) {
  return <span className={cn("font-mono text-[11px] font-bold", methodColor(method))}>{method}</span>;
}

export function PanelTabs<T extends string>({ tabs, active, onChange }: {
  tabs: ReadonlyArray<{ id: T; label: string; badge?: string | number; icon?: ReactNode }>;
  active: T;
  onChange: (tab: T) => void;
}) {
  return (
    <div className="flex min-h-10 shrink-0 items-stretch gap-4 overflow-x-auto whitespace-nowrap border-b border-border px-3">
      {tabs.map(({ id, label, badge, icon }) => (
        <button
          key={id}
          type="button"
          onClick={() => onChange(id)}
          aria-current={active === id ? "page" : undefined}
          className={cn(
            "inline-flex shrink-0 items-center gap-1.5 border-b-2 px-1 text-xs transition-colors",
            active === id ? "border-primary font-semibold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          {icon}
          {label}
          {badge !== undefined && (
            <span aria-hidden="true" className="rounded bg-muted px-1 py-0.5 text-[10px] leading-none tabular-nums text-muted-foreground">{badge}</span>
          )}
        </button>
      ))}
    </div>
  );
}

function urlQueryPairs(url: string): Array<[string, string]> {
  const trimmed = url.trim();
  const hashIndex = trimmed.indexOf("#");
  const beforeHash = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const queryIndex = beforeHash.indexOf("?");
  if (queryIndex < 0) return [];
  const query = beforeHash.slice(queryIndex + 1);
  return query ? [...new URLSearchParams(query).entries()] : [];
}

function splitUrlQuery(url: string) {
  const trimmed = url.trim();
  const hashIndex = trimmed.indexOf("#");
  const beforeHash = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const hash = hashIndex >= 0 ? trimmed.slice(hashIndex) : "";
  const queryIndex = beforeHash.indexOf("?");
  if (queryIndex < 0) return { base: trimmed, pairs: [] as Array<[string, string]> };
  const base = beforeHash.slice(0, queryIndex);
  const query = beforeHash.slice(queryIndex + 1);
  return { base: base + hash, pairs: query ? [...new URLSearchParams(query).entries()] : [] };
}

export function RequestDetails({ draft, update }: { draft: RequestDraft; update: (patch: Partial<RequestDraft>) => void }) {
  const [section, setSection] = useState<(typeof sections)[number]["id"]>("params");
  const queryPairs = urlQueryPairs(draft.url);
  const importQueryParams = () => {
    const { base, pairs } = splitUrlQuery(draft.url);
    if (!pairs.length) return;
    update({
      url: base,
      params: [...pairs.map(([name, value]) => newField(name, value)), ...draft.params, newField()],
    });
    toast.success(`已导入 ${pairs.length} 个 URL 参数`);
  };
  const countFields = (fields: Field[]) => fields.filter(({ enabled, name }) => enabled && name.trim()).length || undefined;
  const bodyBadge = draft.bodyType === "none" ? undefined
    : draft.method === "GET" || draft.method === "HEAD" ? "不发送"
      : bodyTypes.find(({ value }) => value === draft.bodyType)?.label;
  const authBadge = draft.authType === "bearer" ? "Bearer"
    : draft.authType === "basic" ? "Basic"
      : draft.authType === "raw" ? "Raw"
        : draft.authType === "token" ? "token"
          : draft.authType === "x-token" ? "X-Token"
            : draft.authType === "custom" ? "自定义"
              : undefined;
  const badges = {
    params: countFields(draft.params),
    headers: countFields(draft.headers),
    body: bodyBadge,
    auth: authBadge,
    settings: draft.timeoutSeconds === 30 ? undefined : `${draft.timeoutSeconds}s`,
  };
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelTabs tabs={sections.map((tab) => ({ ...tab, badge: badges[tab.id] }))} active={section} onChange={setSection} />
      <div className="min-h-0 flex-1 overflow-auto">
        {section === "params" && (
          <>
            {queryPairs.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-panel-subtle/70 px-3 py-2 text-[11px] text-muted-foreground">
                <span>URL 中包含 {queryPairs.length} 个查询参数</span>
                <Button size="sm" variant="secondary" onClick={importQueryParams}>导入到参数列表</Button>
              </div>
            )}
            <Fields title="参数列表" fields={draft.params} onChange={(params) => update({ params })} />
          </>
        )}
        {section === "headers" && <Fields title="请求头列表" fields={draft.headers} onChange={(headers) => update({ headers })} />}
        {section === "body" && <RequestBodyEditor draft={draft} update={update} />}
        {section === "auth" && (
          <div className="grid max-w-md gap-4 p-4">
            <label className="grid gap-2 text-xs">
              授权方式
              <Select value={draft.authType} onChange={(event) => update({ authType: event.target.value as AuthType })}>
                {authTypes.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
              </Select>
            </label>
            {draft.authType === "bearer" && (
              <label className="grid gap-2 text-xs">
                Bearer Token
                <PasswordInput autoComplete="off" visibilityLabel="Token" value={draft.token} onChange={(event) => update({ token: event.target.value })} />
              </label>
            )}
            {(draft.authType === "raw" || draft.authType === "token" || draft.authType === "x-token") && (
              <>
                <label className="grid gap-2 text-xs">
                  Token
                  <PasswordInput autoComplete="off" visibilityLabel="Token" value={draft.token} onChange={(event) => update({ token: event.target.value })} />
                </label>
                <p className="text-[11px] text-muted-foreground">
                  {draft.authType === "raw"
                    ? "将发送请求头：Authorization: <Token>（不自动添加 Bearer 前缀）"
                    : draft.authType === "token"
                      ? "将发送请求头：token: <Token>"
                      : "将发送请求头：X-Token: <Token>"}
                </p>
              </>
            )}
            {draft.authType === "custom" && (
              <>
                <label className="grid gap-2 text-xs">
                  请求头名称
                  <Input autoComplete="off" placeholder="例如 X-API-Key" value={draft.authHeaderName ?? ""} onChange={(event) => update({ authHeaderName: event.target.value })} />
                </label>
                <label className="grid gap-2 text-xs">
                  请求头值
                  <PasswordInput autoComplete="off" visibilityLabel="授权值" value={draft.token} onChange={(event) => update({ token: event.target.value })} />
                </label>
              </>
            )}
            {draft.authType === "basic" && (
              <>
                <label className="grid gap-2 text-xs">用户名<Input autoComplete="off" value={draft.username} onChange={(event) => update({ username: event.target.value })} /></label>
                <label className="grid gap-2 text-xs">密码<PasswordInput autoComplete="off" value={draft.password} onChange={(event) => update({ password: event.target.value })} /></label>
              </>
            )}
          </div>
        )}
        {section === "settings" && (<>
          <label className="flex items-center gap-2 px-4 pt-4 text-xs"><input type="checkbox" checked={draft.allowPrivate !== false} onChange={e => update({ allowPrivate: e.target.checked })} />允许此请求访问本机和内网（桌面端）</label>
          <label className="flex items-center gap-3 p-4 text-xs">
            请求超时
            <Select value={draft.timeoutSeconds} onChange={(event) => update({ timeoutSeconds: Number(event.target.value) })}>
              {[5, 10, 30, 60, 120].map((seconds) => <option key={seconds} value={seconds}>{seconds} 秒</option>)}
            </Select>
          </label>
          <label className="grid max-w-md gap-2 px-4 pb-4 text-xs">
            幂等键
            <Input
              value={draft.idempotencyKey ?? ""}
              placeholder="仅 POST、PUT、PATCH、DELETE 会发送 Idempotency-Key"
              onChange={(event) => update({ idempotencyKey: event.target.value })}
            />
          </label></>
        )}
      </div>
    </div>
  );
}

function RequestBodyEditor({ draft, update }: { draft: RequestDraft; update: (patch: Partial<RequestDraft>) => void }) {
  const format = bodyTypes.find(({ value }) => value === draft.bodyType) ?? bodyTypes[0];
  const hasFields = draft.bodyType === "form-data" || draft.bodyType === "urlencoded";
  const placeholder = draft.bodyType === "json"
    ? '{\n  "key": "value"\n}'
    : draft.bodyType === "merge-patch" ? '{\n  "nickname": "Tom",\n  "phone": null\n}'
    : draft.bodyType === "json-patch" ? '[\n  {"op":"replace","path":"/nickname","value":"Tom"}\n]'
    : draft.bodyType === "xml" ? "<item>value</item>" : "输入请求体";

  const formatJson = () => {
    try {
      update({ body: JSON.stringify(JSON.parse(draft.body), null, 2) });
      toast.success("已格式化 JSON");
    } catch {
      toast.error("请求体不是有效的 JSON，无法格式化");
    }
  };

  return (
    <div className="flex min-h-full flex-col">
      <div className="flex shrink-0 items-center gap-1 px-3 py-3 text-xs">
        <span className="text-muted-foreground">数据类型</span>
        <Dropdown.Root>
          <Dropdown.Trigger asChild>
            <button
              type="button"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-panel px-2 font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              aria-label={`请求体数据类型：${format.label}`}
            >
              {format.label}<ChevronDown className="size-3.5" aria-hidden="true" />
            </button>
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content align="start" sideOffset={3} className="z-40 min-w-30 rounded-lg border border-border bg-panel p-1 text-xs shadow-lg">
              <Dropdown.RadioGroup value={draft.bodyType} onValueChange={(value) => update({ bodyType: value as BodyType })}>
                {bodyTypes.map(({ value, label }) => (
                  <Dropdown.RadioItem key={value} value={value} className="flex cursor-pointer items-center justify-between gap-3 rounded-md px-2.5 py-2 outline-none data-[highlighted]:bg-muted">
                    {label}
                    <Dropdown.ItemIndicator><Check className="size-3.5" aria-hidden="true" /></Dropdown.ItemIndicator>
                  </Dropdown.RadioItem>
                ))}
              </Dropdown.RadioGroup>
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
        {(draft.bodyType === "json" || draft.bodyType === "merge-patch" || draft.bodyType === "json-patch") && (
          <Button size="sm" variant="ghost" className="ml-auto" disabled={!draft.body.trim()} onClick={formatJson}>格式化 JSON</Button>
        )}
      </div>
      {draft.bodyType !== "none" && (draft.method === "GET" || draft.method === "HEAD") && (
        <p className="px-3 pb-3 text-xs text-muted-foreground">GET 和 HEAD 不发送请求体，参数请放在 URL 中。POST、PUT、PATCH、DELETE 和 OPTIONS 会发送当前请求体。</p>
      )}
      {draft.bodyType === "none" && <div className="flex-1 content-center"><EmptyPanel>该请求没有 Body</EmptyPanel></div>}
      {hasFields && (
        <Fields
          title={draft.bodyType === "form-data" ? "表单字段" : "URL 编码字段"}
          fields={draft.bodyFields ?? []}
          onChange={(bodyFields) => update({ bodyFields })}
        />
      )}
      {draft.bodyType === "file" && <BodyFileEditor file={draft.bodyFile} onChange={(bodyFile) => update({ bodyFile })} />}
      {draft.bodyType !== "none" && !hasFields && draft.bodyType !== "file" && (
        <div className="flex flex-1 flex-col px-3 pb-3">
          <Textarea
            className="min-h-40 flex-1 resize-y font-mono leading-6"
            aria-label="请求体"
            spellCheck={false}
            value={draft.body}
            onChange={(event) => update({ body: event.target.value })}
            placeholder={placeholder}
          />
        </div>
      )}
    </div>
  );
}

function BodyFileEditor({ file, onChange }: { file: RequestDraft["bodyFile"]; onChange: (file: RequestDraft["bodyFile"]) => void }) {
  const picker = useRef<HTMLInputElement>(null);
  const selectionId = useRef(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => { selectionId.current += 1; }, []);

  const select = async (selected: File) => {
    const id = ++selectionId.current;
    onChange(undefined);
    setLoading(true);
    setError("");
    try {
      const bodyFile = await loadBodyFile(selected);
      if (id === selectionId.current) onChange(bodyFile);
    } catch (reason) {
      if (id === selectionId.current) setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (id === selectionId.current) setLoading(false);
    }
  };

  return (
    <div className="space-y-2 px-3 pb-3">
      <div className="flex min-h-12 flex-wrap items-center gap-2 rounded-lg border border-border px-2 py-2">
        <input
          ref={picker}
          tabIndex={-1}
          className="sr-only"
          type="file"
          aria-label="请求体文件"
          onChange={(event) => {
            const selected = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            if (selected) void select(selected);
          }}
        />
        <Button size="sm" disabled={loading} onClick={() => picker.current?.click()}>选择文件</Button>
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground" title={file?.name}>
          {file && <File className="size-3.5 shrink-0" aria-hidden="true" />}
          <span className="truncate">{loading ? "正在读取…" : file?.name ?? "尚未选择文件"}</span>
          {file && <span className="shrink-0 tabular-nums">{file.size.toLocaleString()} B</span>}
        </span>
        {file && <Button size="icon-sm" variant="ghost" aria-label="移除请求体文件" onClick={() => onChange(undefined)}><X className="size-3.5" /></Button>}
      </div>
      <p className="text-[11px] text-muted-foreground">文件按原始字节发送，最大 1 MiB。</p>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  );
}

function parseKeyValueText(text: string): Array<[string, string]> {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];
  const pieces = normalized.includes("\n")
    ? normalized.split("\n")
    : normalized.includes("&")
      ? normalized.split("&")
      : normalized.split(";");
  const result: Array<[string, string]> = [];
  for (const piece of pieces) {
    const line = piece.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    const equals = line.indexOf("=");
    const delimiter = equals >= 0 && (colon < 0 || equals < colon) ? "=" : colon >= 0 ? ":" : "";
    if (!delimiter) {
      result.push([line, ""]);
      continue;
    }
    const index = delimiter === "=" ? equals : colon;
    const name = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim();
    if (name || value) result.push([name, value]);
  }
  return result;
}

function Fields({ title, fields, onChange }: { title: string; fields: Field[]; onChange: (fields: Field[]) => void }) {
  const tableRef = useRef<HTMLTableElement>(null);
  const rows = fields.length ? fields : [{ id: "first", enabled: true, name: "", value: "" }];
  const update = (id: string, patch: Partial<Field>) => {
    const next = rows.map((field) => field.id === id ? { ...field, ...patch } : field);
    const target = next.find((field) => field.id === id);
    const isLast = rows[rows.length - 1]?.id === id;
    const hasContent = Boolean(target && (target.name.trim() || target.value.trim()));
    // 在最后一行输入内容时自动追加空行，连续录入无需反复点击“添加”。
    onChange(isLast && hasContent ? [...next, newField()] : next);
  };
  const focusRowKey = (rowNumber: number) => {
    requestAnimationFrame(() => {
      tableRef.current?.querySelector<HTMLInputElement>(`input[aria-label="第 ${rowNumber} 项键"]`)?.focus();
    });
  };
  const appendRow = () => {
    const next = [...rows, newField()];
    onChange(next);
    focusRowKey(next.length);
  };
  return (
    <>
      <div className="flex min-h-11 items-center justify-between gap-2 px-3">
        <span className="text-xs text-muted-foreground">{title}</span>
        <div className="flex gap-1">
          <Button variant="ghost" size="sm" onClick={appendRow}><Plus className="size-3.5" />添加</Button>
          <Button variant="ghost" size="icon-sm" title="清空列表" aria-label={`清空${title}`} disabled={!fields.length} onClick={() => onChange([])}><Trash2 className="size-3.5" /></Button>
        </div>
      </div>
      <table ref={tableRef} className="w-full table-fixed border-separate border-spacing-0 text-xs">
        <thead className="sticky top-0 z-10 text-left font-medium text-muted-foreground">
          <tr className="bg-panel-subtle [&>th]:border-y [&>th]:border-border">
            <th className="w-9" scope="col"><span className="sr-only">启用</span></th>
            <th className="border-l border-border px-2.5 py-2" scope="col">键</th>
            <th className="border-l border-border px-2.5 py-2" scope="col">值</th>
            <th className="w-9" scope="col"><span className="sr-only">删除</span></th>
          </tr>
        </thead>
        <tbody>
          {rows.map((field, index) => (
            <tr key={field.id} className="hover:bg-panel-subtle [&>td]:border-b [&>td]:border-border">
              <td className="text-center"><input type="checkbox" aria-label={`启用第 ${index + 1} 项`} checked={field.enabled} onChange={(event) => update(field.id, { enabled: event.target.checked })} className="accent-primary" /></td>
              <td className="border-l border-border">
                <FieldInput
                  aria-label={`第 ${index + 1} 项键`}
                  value={field.name}
                  placeholder="键"
                  onChange={(event) => update(field.id, { name: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    event.currentTarget.closest("tr")?.querySelectorAll<HTMLInputElement>("input")[2]?.focus();
                  }}
                  onPaste={(event) => {
                    const text = event.clipboardData.getData("text/plain");
                    if (!text || !/[\n&=:]/.test(text)) return;
                    const parsed = parseKeyValueText(text);
                    if (!parsed.length) return;
                    event.preventDefault();
                    const next = rows.map((entry) => entry.id === field.id ? { ...entry, enabled: true, name: parsed[0][0], value: parsed[0][1] } : entry);
                    const extra = parsed.slice(1).map(([name, value]) => newField(name, value));
                    onChange([...next, ...extra, newField()]);
                    focusRowKey(next.length + extra.length + 1);
                  }}
                />
              </td>
              <td className="border-l border-border">
                <FieldInput
                  aria-label={`第 ${index + 1} 项值`}
                  value={field.value}
                  placeholder="值"
                  onChange={(event) => update(field.id, { value: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    if (index < rows.length - 1) {
                      event.currentTarget.closest("tr")?.nextElementSibling?.querySelector<HTMLInputElement>('input[aria-label$="项键"]')?.focus();
                      return;
                    }
                    if (!field.name.trim() && !field.value.trim()) return;
                    appendRow();
                  }}
                />
              </td>
              <td className="text-center"><Button variant="ghost" size="icon-sm" aria-label={`移除第 ${index + 1} 项`} onClick={() => onChange(fields.filter(({ id }) => id !== field.id))}><X className="size-3" /></Button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function FieldInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input className="w-full min-w-0 bg-transparent px-2.5 py-2 text-xs outline-none placeholder:text-muted-foreground/60 focus:bg-muted/45" {...props} />;
}

const responseTabs = [
  { id: "body", label: "响应体" },
  { id: "headers", label: "响应头" },
  { id: "cookies", label: "Set-Cookies" },
  { id: "performance", label: "性能" },
] as const;

function formatResponseBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

const jsonTokenClass: Record<JsonTokenKind, string> = {
  key: "text-emerald-700 dark:text-emerald-400",
  string: "text-orange-600 dark:text-orange-400",
  number: "text-teal-700 dark:text-teal-300",
  literal: "text-violet-700 dark:text-violet-300",
  punctuation: "text-muted-foreground",
  plain: "",
};

export function EmptyPanel({ children }: { children: ReactNode }) {
  return <div className="grid h-full min-h-30 place-items-center px-4 py-6 text-center text-xs text-muted-foreground">{children}</div>;
}

function RequestEmptyIllustration() {
  return (
    <svg viewBox="0 0 160 120" className="h-24 w-32 text-foreground" aria-hidden="true">
      <circle cx="80" cy="60" r="46" fill="var(--panel-subtle)" />
      <rect x="48" y="38" width="64" height="44" rx="8" fill="var(--panel)" stroke="currentColor" strokeWidth="1.5" />
      <path d="M48 50 H112" stroke="currentColor" strokeWidth="1.2" />
      <circle cx="56" cy="44" r="1.8" fill="currentColor" />
      <circle cx="62" cy="44" r="1.8" fill="currentColor" />
      <path d="M68 60 L62 66 L68 72 M92 60 L98 66 L92 72 M84 58 L76 74" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M28 34 l0 8 M24 38 l8 0" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      <path d="M130 80 l0 8 M126 84 l8 0" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
      <circle cx="126" cy="34" r="1.5" fill="currentColor" />
    </svg>
  );
}

export function ResponsePanel({ result, error, loading, method }: { result?: HttpResponse; error?: string; loading?: boolean; method?: HttpMethod }) {
  const [section, setSection] = useState<(typeof responseTabs)[number]["id"]>("body");
  const [bodyMode, setBodyMode] = useState<"pretty" | "raw">("pretty");
  const [wrapBody, setWrapBody] = useState(true);
  const [bodyQuery, setBodyQuery] = useState("");
  const [selectedMatch, setSelectedMatch] = useState(0);
  const [headerQuery, setHeaderQuery] = useState("");
  const activeMark = useRef<HTMLElement>(null);
  const body = result?.body ?? "";
  const truncated = result?.truncated ?? false;
  const prettyBody = useMemo(() => truncated ? undefined : formatResponseJson(body), [body, truncated]);
  const displayBody = bodyMode === "pretty" ? prettyBody ?? body : body;
  const jsonTokens = useMemo(
    () => bodyMode === "pretty" && prettyBody !== undefined && displayBody.length <= 200_000 ? tokenizeJson(displayBody) : null,
    [bodyMode, displayBody, prettyBody],
  );
  const matches = useMemo(() => findResponseMatches(displayBody, bodyQuery), [displayBody, bodyQuery]);
  const matchIndex = matches.length ? selectedMatch % matches.length : 0;
  const matchStart = matches[matchIndex];

  useEffect(() => {
    activeMark.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [displayBody, bodyQuery, matchIndex, section]);

  if (!result || loading || error) {
    return (
      <div className="flex h-full min-h-0 flex-col overflow-auto">
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-panel px-3 text-xs font-semibold">响应</div>
        <div className="min-h-0 flex-1">
          {loading ? (
            <EmptyPanel><span role="status" className="inline-flex items-center gap-2"><LoaderCircle className="size-4 animate-spin" aria-hidden="true" />正在发送请求…</span></EmptyPanel>
          ) : error ? (
            <div className="m-3 break-words rounded-lg border border-danger/20 bg-danger-soft px-3 py-2.5 text-xs leading-6 text-danger" role="alert">{error}</div>
          ) : (
            <EmptyPanel>
              <span className="grid justify-items-center gap-1.5">
                <RequestEmptyIllustration />
                <span className="text-xs font-semibold text-foreground">等待发送请求</span>
                <span className="text-[11px] text-muted-foreground">输入 URL 或粘贴 cURL，在地址栏按 Enter 发送</span>
              </span>
            </EmptyPanel>
          )}
        </div>
      </div>
    );
  }

  const searchingHeaders = headerQuery.trim().toLowerCase();
  const headers = searchingHeaders
    ? result.headers.filter(({ name, value }) => name.toLowerCase().includes(searchingHeaders) || value.toLowerCase().includes(searchingHeaders))
    : result.headers;
  const mimeType = result.headers.find(({ name }) => name.toLowerCase() === "content-type")?.value.split(";")[0].trim();
  const setCookieHeaders = result.headers.filter(({ name }) => name.toLowerCase() === "set-cookie");
  const setCookies = parseSetCookieHeaders(result.headers);
  const performanceRows = [
    { label: "HTTP 版本", value: result.http_version ?? "未知" },
    { label: "状态", value: `${result.status}${result.status_text ? ` ${result.status_text}` : ""}` },
    { label: "总耗时", value: `${result.duration_ms} ms` },
    { label: "大小", value: formatResponseBytes(result.bytes_received) },
    { label: "Content-Type", value: mimeType ?? "—" },
    { label: "响应体截断", value: result.truncated ? "是（仅保留前 1 MiB）" : "否" },
  ];
  const sectionLabel = section === "body" ? "响应体" : section === "headers" ? "响应头" : section === "cookies" ? "Set-Cookies" : "性能";
  const content = section === "headers"
    ? headers.map(({ name, value }) => `${name}: ${value}`).join("\n")
    : section === "cookies"
      ? setCookieHeaders.map(({ value }) => value).join("\n")
      : section === "performance"
        ? performanceRows.map(({ label, value }) => `${label}: ${value}`).join("\n")
        : displayBody;
  const updateBodyQuery = (value: string) => {
    setBodyQuery(value);
    setSelectedMatch(0);
  };
  const moveMatch = (delta: number) => {
    if (matches.length) setSelectedMatch((matchIndex + delta + matches.length) % matches.length);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      toast.success(`已复制${sectionLabel}`);
    } catch {
      toast.error("无法复制到剪贴板");
    }
  };
  const renderBody = () => {
    if (!jsonTokens) {
      return matchStart === undefined ? displayBody : (
        <>
          {displayBody.slice(0, matchStart)}
          <mark ref={activeMark} className="scroll-m-3 rounded-sm bg-primary px-px text-primary-foreground">{displayBody.slice(matchStart, matchStart + bodyQuery.length)}</mark>
          {displayBody.slice(matchStart + bodyQuery.length)}
        </>
      );
    }
    if (matchStart === undefined || !bodyQuery) {
      return jsonTokens.map((token, index) => (
        <span key={index} className={jsonTokenClass[token.kind]}>{token.text}</span>
      ));
    }
    const matchEnd = matchStart + bodyQuery.length;
    let offset = 0;
    let refAssigned = false;
    return jsonTokens.map((token, index) => {
      const start = offset;
      const end = start + token.text.length;
      offset = end;
      const className = jsonTokenClass[token.kind];
      if (end <= matchStart || start >= matchEnd) {
        return <span key={index} className={className}>{token.text}</span>;
      }
      const from = Math.max(0, matchStart - start);
      const to = Math.min(token.text.length, matchEnd - start);
      const ref = refAssigned ? undefined : activeMark;
      refAssigned = true;
      return (
        <span key={index} className={className}>
          {from > 0 ? token.text.slice(0, from) : null}
          <mark ref={ref} className="scroll-m-3 rounded-sm bg-primary px-px text-primary-foreground">{token.text.slice(from, to)}</mark>
          {to < token.text.length ? token.text.slice(to) : null}
        </span>
      );
    });
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-b border-border bg-panel-subtle px-3 py-1.5 text-xs">
        <h2 className="font-semibold">响应</h2>
        <ResponseStatus response={result} />
        <span className="tabular-nums text-muted-foreground">{result.duration_ms} ms</span>
        <span className="tabular-nums text-muted-foreground">{result.bytes_received.toLocaleString()} B</span>
        {mimeType && <span className="max-w-40 min-w-0 truncate rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground" title={mimeType}>{mimeType}</span>}
        <div className="ml-auto flex shrink-0 gap-0.5">
          <Button variant="ghost" size="icon-sm" aria-label={`复制${sectionLabel}`} title={`复制${sectionLabel}`} disabled={!content} onClick={() => void copy()}><Copy className="size-3.5" /></Button>
          <Button variant="ghost" size="icon-sm" aria-label={`下载${sectionLabel}`} title={`下载${sectionLabel}`} disabled={!content} onClick={() => {
            const json = section === "body" && prettyBody !== undefined;
            downloadFile(
              json ? "response.json"
                : section === "headers" ? "response-headers.txt"
                  : section === "cookies" ? "response-cookies.txt"
                    : section === "performance" ? "response-performance.txt"
                      : "response.txt",
              content,
              json ? "application/json" : "text/plain;charset=utf-8",
            );
          }}><ArrowDownToLine className="size-3.5" /></Button>
        </div>
      </div>
      {describeHttpResponse(result, method).length > 0 && (
        <ul className="shrink-0 space-y-1 border-b border-border bg-panel px-3 py-2 text-[11px] leading-5 text-muted-foreground">
          {describeHttpResponse(result, method).map((note) => <li key={note}>{note}</li>)}
        </ul>
      )}
      <PanelTabs
        tabs={[
          responseTabs[0],
          { ...responseTabs[1], badge: result.headers.length },
          { ...responseTabs[2], badge: setCookies.length || undefined },
          responseTabs[3],
        ]}
        active={section}
        onChange={setSection}
      />
      {section === "body" && truncated && <p className="shrink-0 border-b border-border bg-warning-soft px-3 py-2 text-xs text-warning">响应体已截断，显示并可导出前 1 MiB 内容。</p>}
      {section === "body" && body && (
        <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-3 py-1.5">
          {prettyBody !== undefined && (
            <div className="flex shrink-0 rounded-md border border-border p-0.5" role="group" aria-label="响应体显示格式">
              {(["pretty", "raw"] as const).map((mode) => (
                <button key={mode} type="button" aria-pressed={bodyMode === mode} onClick={() => { setBodyMode(mode); setSelectedMatch(0); }} className={cn(
                  "h-6 rounded px-2 text-xs transition-colors",
                  bodyMode === mode ? "bg-muted font-semibold text-foreground" : "text-muted-foreground hover:text-foreground",
                )}>{mode === "pretty" ? "格式化" : "原文"}</button>
              ))}
            </div>
          )}
          <Button variant="ghost" size="icon-sm" aria-pressed={wrapBody} aria-label="响应体自动换行" title="自动换行" className={cn("shrink-0", wrapBody && "bg-muted text-foreground")} onClick={() => setWrapBody((current) => !current)}><WrapText className="size-4" /></Button>
          <div className="flex min-w-32 flex-1 items-center gap-1">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-2 left-2 size-3.5 text-muted-foreground" aria-hidden="true" />
              <Input
                type="search" className="h-7 pl-7" aria-label="查找响应内容" placeholder="查找响应内容" value={bodyQuery} maxLength={256}
                onChange={(event) => updateBodyQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    moveMatch(event.shiftKey ? -1 : 1);
                  } else if (event.key === "Escape" && bodyQuery) {
                    event.stopPropagation();
                    updateBodyQuery("");
                  }
                }}
              />
            </div>
            {bodyQuery && (
              <>
                <span className="shrink-0 whitespace-nowrap px-1 text-[11px] tabular-nums text-muted-foreground" role="status" aria-live="polite">
                  {matches.length ? `${matchIndex + 1} / ${matches.length.toLocaleString()}` : "无匹配"}
                </span>
                <Button variant="ghost" size="icon-sm" disabled={!matches.length} onClick={() => moveMatch(-1)} aria-label="上一个匹配" title="上一个匹配 (Shift+Enter)" className="w-6 shrink-0"><ArrowUp className="size-3.5" /></Button>
                <Button variant="ghost" size="icon-sm" disabled={!matches.length} onClick={() => moveMatch(1)} aria-label="下一个匹配" title="下一个匹配 (Enter)" className="w-6 shrink-0"><ArrowDown className="size-3.5" /></Button>
              </>
            )}
          </div>
        </div>
      )}
      {section === "headers" && result.headers.length > 0 && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-3 py-1.5">
          <Input type="search" className="h-7 max-w-xs" aria-label="筛选响应头" placeholder="查找头字段名或值" value={headerQuery} maxLength={256} onChange={(event) => setHeaderQuery(event.target.value)} />
          {searchingHeaders && <span role="status" className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{headers.length} / {result.headers.length} 项</span>}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-auto">
        {section === "headers" && (searchingHeaders && !headers.length ? <EmptyPanel>没有匹配的响应头</EmptyPanel> : <HeadersTable headers={headers} />)}
        {section === "body" && !body && <EmptyPanel>响应体为空</EmptyPanel>}
        {section === "body" && body && (
          <pre className={cn("min-w-0 p-3 font-mono text-xs leading-[1.65]", wrapBody ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "w-max min-w-full whitespace-pre")}>
            {renderBody()}
          </pre>
        )}
        {section === "cookies" && (setCookies.length ? (
          <table className="w-full border-separate border-spacing-0 text-left text-xs">
            <thead className="sticky top-0 z-10 bg-panel-subtle text-[11px] text-muted-foreground">
              <tr>
                {["名称", "值", "Domain", "Path", "有效期", "属性"].map((label) => (
                  <th key={label} className="border-b border-border px-3 py-2 font-medium">{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {setCookies.map((cookie, index) => (
                <tr key={`${cookie.name}-${index}`} className="align-top">
                  <td className="border-b border-border px-3 py-2 font-mono font-medium">{cookie.name}</td>
                  <td className="max-w-64 break-all border-b border-border px-3 py-2 font-mono">{cookie.value}</td>
                  <td className="border-b border-border px-3 py-2">{cookie.domain ?? "—"}</td>
                  <td className="border-b border-border px-3 py-2">{cookie.path ?? "—"}</td>
                  <td className="border-b border-border px-3 py-2">{cookie.maxAge !== undefined ? `${cookie.maxAge}s` : cookie.expires ?? "会话"}</td>
                  <td className="border-b border-border px-3 py-2">
                    {[cookie.httpOnly && "HttpOnly", cookie.secure && "Secure", cookie.sameSite && `SameSite=${cookie.sameSite}`].filter(Boolean).join(" · ") || "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <EmptyPanel>没有 Set-Cookie 响应头</EmptyPanel>)}
        {section === "performance" && (
          <dl className="grid max-w-md gap-3 p-4 text-xs">
            {performanceRows.map(({ label, value }) => (
              <div key={label} className="flex flex-wrap items-baseline gap-2">
                <dt className="font-semibold text-foreground">{label}</dt>
                <dd className={cn(
                  "text-muted-foreground",
                  label === "状态" && (result.status >= 200 && result.status < 300
                    ? "font-semibold text-success"
                    : result.status >= 400 ? "font-semibold text-danger" : "font-semibold text-foreground"),
                )}>{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  );
}

export function ResponseStatus({ response }: { response: HttpResponse }) {
  const success = response.status >= 200 && response.status < 300;
  const failed = response.status >= 400;
  return <span className={cn("rounded-md px-2 py-1 font-semibold tabular-nums", success ? "bg-success-soft text-success" : failed ? "bg-danger-soft text-danger" : "bg-muted text-foreground")}>{response.status}{response.status_text && ` ${response.status_text}`}</span>;
}

export function HeadersTable({ headers }: { headers: Header[] }) {
  if (!headers.length) return <p className="px-3 py-4 text-xs text-muted-foreground">没有可显示的头字段</p>;
  return (
    <dl className="text-xs">
      {headers.map(({ name, value }, index) => (
        <div key={`${name}-${index}`} className="grid grid-cols-[minmax(70px,1fr)_minmax(0,2fr)] gap-3 border-b border-border px-3 py-2">
          <dt className="break-all font-medium text-muted-foreground">{name}</dt>
          <dd className="break-all font-mono">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function draftTabLabel(draft: RequestDraft) {
  const name = draft.name.trim();
  if (name) return name;
  const url = draft.url.trim();
  if (!url || /^curl(?:\.exe)?\s/i.test(url)) return "未命名";
  try {
    const parsed = new URL(url);
    const path = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname : "";
    return `${parsed.host}${path}`.slice(0, 40);
  } catch {
    return url.replace(/^https?:\/\//i, "").slice(0, 40) || "未命名";
  }
}

export function RequestStrip({ drafts, activeId, loadingId, onOpen, onClose, onAdd }: {
  drafts: RequestDraft[];
  activeId: string;
  loadingId: string | null;
  onOpen: (id: string) => void;
  onClose: (id: string) => void;
  onAdd: () => void;
}) {
  return (
    <div role="group" aria-label="已打开的请求" className="flex h-11 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border bg-panel px-3">
      {drafts.map((draft) => {
        const label = draftTabLabel(draft);
        return (
          <div
            key={draft.id}
            className={cn(
              "flex h-8 max-w-52 shrink-0 items-center rounded-lg border transition-colors",
              draft.id === activeId ? "border-border bg-panel-subtle/70 shadow-xs" : "border-transparent text-muted-foreground hover:bg-muted/50",
            )}
          >
            <button
              type="button"
              className="flex h-full min-w-0 items-center gap-2 px-2.5 text-xs"
              aria-current={draft.id === activeId ? "page" : undefined}
              title={draft.name.trim() || draft.url.trim() || "未命名"}
              onClick={() => onOpen(draft.id)}
              onAuxClick={(event) => {
                if (event.button !== 1) return;
                event.preventDefault();
                onClose(draft.id);
              }}
            >
              <MethodLabel method={draft.method} /><span className="truncate font-medium">{label}</span>
              {loadingId === draft.id && <LoaderCircle className="size-3 shrink-0 animate-spin text-muted-foreground" aria-label="正在发送" role="img" />}
            </button>
            <Button variant="ghost" size="icon-sm" disabled={loadingId === draft.id} title="关闭请求（鼠标中键也可关闭）" aria-label={`关闭请求 ${label}`} onClick={() => onClose(draft.id)} className="mr-0.5 size-6">
              <X className="size-3.5" />
            </Button>
          </div>
        );
      })}
      <Button variant="ghost" size="icon-sm" onClick={onAdd} className="shrink-0 text-muted-foreground" title="新建请求" aria-label="新建请求"><Plus className="size-4" /></Button>
    </div>
  );
}

export function ActionItem({ icon, children, onClick }: { icon: ReactNode; children: ReactNode; onClick: () => void }) {
  return <button type="button" className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-muted" onClick={onClick}>{icon}{children}</button>;
}
