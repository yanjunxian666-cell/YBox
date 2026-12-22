import { errorMessage } from "@/lib/utils";
import { useState } from "react";
import * as Tabs from "@radix-ui/react-tabs";
import { open } from "@tauri-apps/plugin-dialog";
import { Check, FolderOpen, Plus, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Input, PasswordInput, Select } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Field, reportFailure } from "./OperationsUi";
import { ops } from "./operations-api";
import { protocols, type Forward, type Profile, type Secrets } from "./profiles";

const colors = ["#ef4444", "#f97316", "#eab308", "#22c55e", "#06b6d4", "#3b82f6", "#8b5cf6", "#64748b"];
const authModes = { password: "密码", key: "私钥", agent: "SSH Agent", none: "不验证", auto: "系统默认" };
const flags = {
  sftp: "启用 SFTP",
  lrzsz: "lrzsz",
  trzsz: "trzsz",
  sudo: "SFTP-SUDO",
  x11: "X11 转发",
  enhanced: "增强终端",
  pure: "纯终端模式",
  log: "SSH 诊断日志",
};

export function ServerEditor({
  draft,
  onClose,
  onSave,
}: {
  draft: Profile;
  onClose: () => void;
  onSave: (next: Profile) => Promise<void>;
}) {
  const [p, set] = useState(draft);
  const [secrets, change] = useState<Secrets>({ password: null, proxyPassword: null });
  const [busy, wait] = useState("");
  const [error, fail] = useState("");
  const ssh = p.protocol === "ssh" || p.protocol === "tunnel";
  const serial = p.protocol === "serial";
  const patch = (fields: Partial<Profile>) => {
    set({ ...p, ...fields });
    fail("");
  };
  const field = (key: keyof Profile, label: string, placeholder = "", min = 0, max = 65535) => {
    const numeric = typeof p[key] === "number";
    return (
      <Field label={label}>
        <Input
          type={numeric ? "number" : key === "expires" ? "date" : "text"}
          placeholder={placeholder}
          min={numeric ? min : undefined}
          max={numeric ? max : undefined}
          value={numeric && min && !p[key] ? "" : String(p[key])}
          onChange={(e) => patch({ [key]: numeric ? Number(e.target.value) : e.target.value })}
        />
      </Field>
    );
  };
  const select = (key: keyof Profile, label: string, choices: Record<string, string>) => (
    <Field label={label}>
      <Select
        value={String(p[key])}
        onChange={(e) => patch({ [key]: typeof p[key] === "number" ? Number(e.target.value) : e.target.value })}
      >
        {Object.entries(choices).map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </Select>
    </Field>
  );
  const password = (key: keyof Secrets, label: string, saved: boolean) => (
    <Field label={label}>
      <PasswordInput
        autoComplete="new-password"
        value={secrets[key] ?? ""}
        placeholder={saved && secrets[key] === null ? "已保存，留空保留原密码" : "可选"}
        onChange={(e) => change({ ...secrets, [key]: e.target.value })}
      />
      {saved && (
        <button
          type="button"
          className="text-left text-xs text-muted-foreground"
          onClick={() => change({ ...secrets, [key]: secrets[key] === "" ? null : "" })}
        >
          {secrets[key] === "" ? "已标记清除，点击撤销" : "清除已保存密码"}
        </button>
      )}
    </Field>
  );
  async function submit(test: boolean) {
    wait(test ? "测试中…" : "保存中…");
    fail("");
    try {
      const next = {
        ...p,
        id: p.id || crypto.randomUUID(),
        name: p.name.trim(),
        host: p.host.trim(),
        username: p.username.trim(),
      };
      if (!test && !next.name) throw Error("请填写连接名称");
      if (!next.host) throw Error(serial ? "请填写串口名称" : "请填写 Host");
      const validPort = (port: number) => Number.isInteger(port) && port >= 1 && port <= 65535;
      if (!serial && !validPort(next.port)) throw Error("端口应为 1–65535 之间的整数");
      if (ssh) {
        if (next.proxy !== "off" && !validPort(next.proxyPort)) throw Error("代理端口应为 1–65535 之间的整数");
        if (next.forwards.some((f) => !validPort(f.port) || (f.kind !== "dynamic" && !validPort(f.targetPort)))) {
          throw Error("隧道端口应为 1–65535 之间的整数");
        }
      }
      const result = await ops.prepare(next, secrets, test);
      if (test) return toast.success(result);
      next.credential = result;
      next.hasPassword =
        ssh &&
        ["key", "password"].includes(p.auth) &&
        (secrets.password === null ? p.hasPassword : !!secrets.password);
      next.hasProxyPassword =
        ssh &&
        p.proxy !== "off" &&
        (secrets.proxyPassword === null ? p.hasProxyPassword : !!secrets.proxyPassword);
      await onSave(next);
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      wait("");
    }
  }
  const standard = (
    <div className="grid grid-cols-1 gap-x-4 gap-y-5 sm:grid-cols-2">
      <div>
        颜色标签
        <div className="mt-1.5 flex h-8 items-center gap-2.5">
          {colors.map((color) => (
            <button
              type="button"
              aria-label={"颜色 " + color}
              aria-pressed={p.color === color}
              key={color}
              style={{ backgroundColor: color }}
              onClick={() => patch({ color })}
              className="size-4 rounded-full text-white"
            >
              {p.color === color && <Check className="size-4" />}
            </button>
          ))}
          <button type="button" aria-label="清除颜色" onClick={() => patch({ color: "" })}>
            <X className="size-4 rounded-full border border-border text-muted-foreground" />
          </button>
        </div>
      </div>
      {field("note", "备注", "可选")}
      {field("name", "名称 *", "请输入")}
      {field("host", serial ? "串口 *" : "Host *", serial ? "COM1" : "192.168.1.1")}
      {ssh && field("username", "User")}
      {!serial && field("port", "端口", "", 1)}
      {serial && (
        <>
          {field("baud", "波特率", "", 1, 4000000)}
          {select("bits", "数据位", { 5: "5", 6: "6", 7: "7", 8: "8" })}
          {select("stop", "停止位", { 1: "1", 2: "2" })}
          {select("parity", "校验位", { n: "无", o: "奇", e: "偶", m: "标记", s: "空格" })}
        </>
      )}
      {ssh ? (
        <div className="space-y-4 sm:col-span-2">
          <div className="flex flex-wrap gap-2">
            {Object.entries(authModes).map(
              ([key, label]) =>
                (key !== "auto" || draft.auth === "auto") && (
                  <Button
                    key={key}
                    size="sm"
                    aria-pressed={p.auth === key}
                    className="rounded-full"
                    variant={p.auth === key ? "default" : "secondary"}
                    onClick={() => {
                      if (p.auth !== key) {
                        patch({ auth: key, hasPassword: false });
                        change({ ...secrets, password: "" });
                      }
                    }}
                  >
                    {label}
                  </Button>
                ),
            )}
          </div>
          {p.auth === "key" && (
            <div className="flex items-end gap-2">
              <div className="flex-1">{field("identity", "私钥文件", "本机绝对路径")}</div>
              <Button
                aria-label="选择私钥"
                onClick={() =>
                  void open({ multiple: false })
                    .then((path) => {
                      if (path) patch({ identity: path });
                    })
                    .catch(reportFailure)
                }
              >
                <FolderOpen className="size-4" />
              </Button>
            </div>
          )}
          {["key", "password"].includes(p.auth) ? (
            password("password", p.auth === "key" ? "私钥口令" : "密码", p.hasPassword)
          ) : (
            <p className="text-muted-foreground">
              {p.auth === "none"
                ? "仅请求 SSH none 认证，服务器必须允许。仍验证主机身份。"
                : p.auth === "agent"
                  ? "使用系统 SSH Agent 中已加载的密钥。"
                  : "沿用系统 OpenSSH 认证配置。"}
            </p>
          )}
        </div>
      ) : (
        <p className="text-muted-foreground sm:col-span-2">
          {p.protocol === "rdp"
            ? "使用 Windows 远程桌面，在客户端中登录。"
            : p.protocol === "telnet"
              ? "使用系统 Telnet 或 curl。Telnet 明文传输，仅在可信网络使用。"
              : "使用 Windows 串口终端，按 Ctrl+] 断开。"}
        </p>
      )}
    </div>
  );
  return (
    <Modal
      open
      title={(draft.id ? "编辑 " : "新建 ") + protocols[p.protocol]}
      className="max-w-[840px]"
      onOpenChange={(v) => {
        if (!v && !busy) onClose();
      }}
      footer={
        <>
          <Button
            disabled={!!busy}
            title={ssh ? "测试 SSH 登录。首次连接会自动记录主机指纹，指纹变化会被拒绝。" : undefined}
            onClick={() => void submit(true)}
          >
            {busy.startsWith("测试") ? busy : "测试连接"}
          </Button>
          <Button disabled={!!busy} onClick={onClose}>
            取消
          </Button>
          <Button disabled={!!busy} variant="default" onClick={() => void submit(false)}>
            {busy.startsWith("保存") ? busy : "保存"}
          </Button>
        </>
      }
    >
      <fieldset disabled={!!busy} className="min-w-0 text-xs">
        {!ssh ? (
          standard
        ) : (
          <Tabs.Root defaultValue="标准" className="min-h-[min(410px,54vh)]">
            <Tabs.List aria-label="SSH 设置" className="mb-4 flex rounded-lg bg-muted p-1">
              {["标准", "隧道", "代理", "环境变量", "高级"].map((t) => (
                <Tabs.Trigger
                  key={t}
                  value={t}
                  className="h-7 flex-1 rounded-md data-[state=active]:bg-panel data-[state=active]:shadow-sm"
                >
                  {t}
                </Tabs.Trigger>
              ))}
            </Tabs.List>
            <Tabs.Content value="标准">{standard}</Tabs.Content>
            <Tabs.Content value="隧道">
              <Rules p={p} patch={patch} />
            </Tabs.Content>
            <Tabs.Content value="环境变量">
              <Rules p={p} patch={patch} env />
            </Tabs.Content>
            <Tabs.Content value="代理" className="space-y-5">
              <div className="grid grid-cols-2 gap-4">
                {select("proxy", "代理方式", { off: "关闭", http: "HTTP CONNECT", socks5: "SOCKS5" })}
                <fieldset className="min-w-0" disabled={p.proxy === "off"}>
                  {field("proxyTimeout", "连接超时（秒）", "", 1, 120)}
                </fieldset>
              </div>
              <fieldset disabled={p.proxy === "off"} className="grid grid-cols-2 gap-4 disabled:opacity-60">
                {field("proxyHost", "Host")}
                {field("proxyPort", "端口", "", 1)}
                {field("proxyUser", "账号", "可选")}
                {password("proxyPassword", "代理密码", p.hasProxyPassword)}
              </fieldset>
            </Tabs.Content>
            <Tabs.Content value="高级" className="space-y-4">
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                {(Object.keys(flags) as (keyof typeof flags)[]).map((k) => (
                  <label key={k} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={p[k]}
                      onChange={(e) =>
                        patch({
                          [k]: e.target.checked,
                          ...(k === "pure" && e.target.checked
                            ? { enhanced: false, lrzsz: false, trzsz: false }
                            : {}),
                        })
                      }
                      disabled={p.pure && ["enhanced", "lrzsz", "trzsz"].includes(k)}
                    />
                    {flags[k]}
                  </label>
                ))}
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {field("display", "X11 Display")}
                {field("sftpCommand", "SFTP 命令", "例如 /usr/lib/openssh/sftp-server")}
                {field("heartbeat", "终端心跳时间（秒）")}
                {field("timeout", "连接超时（秒）", "", 1, 120)}
                {select("encoding", "编码", { "UTF-8": "UTF-8", GBK: "GBK", Big5: "Big5" })}
                {field("term", "终端类型")}
                {field("directory", "SFTP 默认路径", "留空使用远程主目录")}
                {field("expires", "到期时间")}
              </div>
              <p className="leading-5 text-muted-foreground">
                增强终端启用压缩与交互优先。纯终端禁用文件入口和传输扩展。传输扩展需要本机 trzsz 客户端。日志记录
                OpenSSH 诊断信息。编码通过 LANG 请求远端语言环境。到期后禁止新连接。
              </p>
            </Tabs.Content>
          </Tabs.Root>
        )}
        {error && (
          <p role="alert" className="mt-3 break-all text-danger">
            {error}
          </p>
        )}
      </fieldset>
    </Modal>
  );
}

function Rules({
  p,
  patch,
  env = false,
}: {
  p: Profile;
  patch: (fields: Partial<Profile>) => void;
  env?: boolean;
}) {
  const label = env ? "环境变量" : "隧道";
  const add = () =>
    env
      ? patch({ variables: [...p.variables, { name: "", value: "" }] })
      : patch({
          forwards: [
            ...p.forwards,
            { name: "", kind: "local", bind: "127.0.0.1", port: 0, target: "127.0.0.1", targetPort: 0 },
          ],
        });
  const update = (i: number, data: Partial<Forward>) =>
    patch({ forwards: p.forwards.map((v, j) => (i === j ? { ...v, ...data } : v)) });
  const cols = env
    ? "grid grid-cols-[1fr_2fr_32px]"
    : "grid min-w-[650px] grid-cols-[1fr_92px_1.25fr_90px_1.25fr_90px_32px]";
  return (
    <>
      <div
        className="min-h-64 overflow-auto rounded-lg border border-border"
        onContextMenu={(e) => {
          if ((e.target as HTMLElement).closest("input,select")) return;
          e.preventDefault();
          add();
        }}
      >
        <div className={cols + " gap-2 bg-muted p-3 text-muted-foreground"}>
          {(env ? ["变量名", "值"] : ["名称", "类型", "绑定 IP", "绑定端口", "目标 IP", "目标端口"]).map((t) => (
            <span key={t}>{t}</span>
          ))}
        </div>
        {env
          ? p.variables.map((v, i) => (
              <div key={i} className={cols + " gap-2 p-2"}>
                {(["name", "value"] as const).map((k) => (
                  <Input
                    key={k}
                    aria-label={k === "name" ? "变量名" : "值"}
                    value={v[k]}
                    onChange={(e) =>
                      patch({
                        variables: p.variables.map((a, j) => (i === j ? { ...a, [k]: e.target.value } : a)),
                      })
                    }
                  />
                ))}
                <Button
                  size="icon"
                  variant="danger-ghost"
                  aria-label="删除变量"
                  onClick={() => patch({ variables: p.variables.filter((_, j) => i !== j) })}
                >
                  <Trash2 size={14} />
                </Button>
              </div>
            ))
          : p.forwards.map((v, i) => (
              <div key={i} className={cols + " gap-2 p-2"}>
                <Input aria-label="隧道名" value={v.name} onChange={(e) => update(i, { name: e.target.value })} />
                <Select
                  aria-label="类型"
                  value={v.kind}
                  onChange={(e) => update(i, { kind: e.target.value as Forward["kind"] })}
                >
                  <option value="local">本地</option>
                  <option value="remote">远程</option>
                  <option value="dynamic">动态</option>
                </Select>
                {(["bind", "port", "target", "targetPort"] as const).map((k, n) => (
                  <Input
                    key={k}
                    aria-label={["绑定 IP", "绑定端口", "目标 IP", "目标端口"][n]}
                    type={n % 2 ? "number" : "text"}
                    min={1}
                    max={65535}
                    disabled={v.kind === "dynamic" && n >= 2}
                    value={v[k] || ""}
                    onChange={(e) => update(i, { [k]: n % 2 ? Number(e.target.value) : e.target.value })}
                  />
                ))}
                <Button
                  size="icon"
                  variant="danger-ghost"
                  aria-label="删除隧道"
                  onClick={() => patch({ forwards: p.forwards.filter((_, j) => i !== j) })}
                >
                  <Trash2 size={14} />
                </Button>
              </div>
            ))}
        {!(env ? p.variables : p.forwards).length && (
          <p className="pt-20 text-center text-muted-foreground">右键空白处添加{label}</p>
        )}
      </div>
      <div className="mt-3 flex items-center justify-between gap-3">
        <span className="text-muted-foreground">
          {env
            ? "由服务端 AcceptEnv 决定是否接收。变量明文保存，请勿填写密钥。"
            : "动态转发提供 SOCKS 代理。绑定非回环 IP 会允许其他主机访问。"}
        </span>
        <Button onClick={add}>
          <Plus size={14} />
          添加{label}
        </Button>
      </div>
    </>
  );
}
