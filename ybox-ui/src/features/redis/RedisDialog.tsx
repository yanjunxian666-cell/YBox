import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, KeyRound } from "lucide-react";
import { useWorkspace } from "@/stores/workspace";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Input, PasswordInput } from "@/components/ui/Input";
import { redisKey, type Profile, type Session } from "./redis-api";
import "@/features/connections/connection-wizard.css";

export function RedisDialog({ initial, close, connected, back, initialPassword = "" }: {
  initialPassword?: string; initial?: Profile; close: () => void; connected: (session?: Session | null) => void; back?: () => void;
}) {
  const client = useQueryClient();
  const [profile, setProfile] = useState<Profile>(() => initial ?? {
    id: "", name: "", host: "127.0.0.1", port: 6379, username: "", database: 0,
    tls: false, readonly: useWorkspace.getState().defaultReadonly, hasPassword: false,
  });
  const [password, setPassword] = useState(initialPassword);
  const [clear, setClear] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  function update(change: Partial<Profile>) {
    setProfile(p => ({ ...p, ...change }));
    setNotice("");
    setError("");
  }
  async function open(test: boolean) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const session = await invoke<Session | null>("redis_open", { profile, password, clear, test });
      if (test) setNotice("连接成功 · PONG");
      else {
        await client.invalidateQueries({ queryKey: redisKey });
        close();
        connected(session);
      }
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  const invalid = busy || !profile.name.trim() || !profile.host.trim() || !Number.isInteger(profile.port)
    || profile.port < 1 || profile.port > 65535 || !Number.isInteger(profile.database) || profile.database < 0 || profile.database > 65535;
  return <Modal open blurBackdrop={false} title={initial?.id ? "编辑 Redis 连接" : "新建 Redis 连接"}
    description="连接单机 Redis。密码保存在系统凭据管理器中。"
    onOpenChange={v => { if (!v && !busy) close(); }} className="ybox-connection-dialog max-w-[620px]"
    footer={<div className="ybox-connection-footer">
      <Button disabled={busy} variant="ghost" onClick={back ?? close}>
        {back && <ChevronLeft className="h-3.5 w-3.5" />}
        {back ? "上一步" : "取消"}
      </Button>
      <div className="ybox-connection-footer__actions">
        <Button disabled={invalid} onClick={() => void open(true)}>测试连接</Button>
        <Button disabled={invalid} variant="default" onClick={() => void open(false)}>{busy ? "处理中…" : "保存并连接"}</Button>
      </div>
    </div>}>
    <fieldset disabled={busy} className="m-0 min-w-0 border-0 p-0">
      <div className="ybox-connection-step-panel">
        <div className="ybox-connection-form ybox-connection-form--grid">
          <div className="ybox-connection-field ybox-connection-field--full">
            <label htmlFor="redis-connection-name">连接名称</label>
            <Input id="redis-connection-name" autoFocus value={profile.name} placeholder="例如：开发缓存" onChange={e => update({ name: e.target.value })} />
          </div>
          <div className="ybox-connection-address ybox-connection-field--full">
            <div className="ybox-connection-field">
              <label htmlFor="redis-connection-host">主机</label>
              <Input id="redis-connection-host" value={profile.host} placeholder="127.0.0.1" className="font-mono" onChange={e => update({ host: e.target.value })} />
            </div>
            <div className="ybox-connection-field">
              <label htmlFor="redis-connection-port">端口</label>
              <Input id="redis-connection-port" type="number" min={1} max={65535} value={profile.port || ""} className="font-mono" onChange={e => update({ port: Number(e.target.value) })} />
            </div>
          </div>
          <div className="ybox-connection-field">
            <label htmlFor="redis-connection-username">用户名 <span className="ybox-connection-optional">可选</span></label>
            <Input id="redis-connection-username" value={profile.username} placeholder="Redis 6+ ACL" autoComplete="username" onChange={e => update({ username: e.target.value })} />
          </div>
          <div className="ybox-connection-field">
            <label htmlFor="redis-connection-database">数据库编号</label>
            <Input id="redis-connection-database" type="number" min={0} max={65535} value={Number.isNaN(profile.database) ? "" : profile.database} className="font-mono" onChange={e => update({ database: e.target.valueAsNumber })} />
          </div>
          <div className="ybox-connection-field ybox-connection-field--full">
            <label htmlFor="redis-connection-password">密码 <span className="ybox-connection-optional">可选</span></label>
            <PasswordInput id="redis-connection-password" icon={<KeyRound className="h-3.5 w-3.5" />} autoComplete="new-password" disabled={clear} value={password}
              placeholder={profile.hasPassword ? "已保存，留空保持不变" : "如服务端启用认证请填写"}
              onChange={e => { setPassword(e.target.value); setNotice(""); }} />
            <p className="ybox-connection-helper">{profile.hasPassword ? "已保存的密码不会显示；留空将保持不变。" : "密码仅保存到系统凭据管理器，不写入本地数据库。"}</p>
          </div>
          <div className="ybox-connection-field ybox-connection-field--full">
            <span className="text-xs font-semibold leading-5">访问选项</span>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-lg border border-border bg-panel-subtle px-3.5 py-3 text-xs">
              <label className="flex items-center gap-2"><input type="checkbox" checked={profile.tls} onChange={e => update({ tls: e.target.checked })} /> TLS 加密</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={profile.readonly} onChange={e => update({ readonly: e.target.checked })} /> 只读连接</label>
              {profile.hasPassword && <label className="flex items-center gap-2"><input type="checkbox" checked={clear} onChange={e => { setClear(e.target.checked); setNotice(""); }} /> 清除密码</label>}
            </div>
          </div>
        </div>
        {notice && <p role="status" className="rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-600">{notice}</p>}
        {error && <p role="alert" className="break-all rounded-lg border border-danger/20 bg-danger-soft px-3.5 py-2.5 text-xs text-danger">{error}</p>}
      </div>
    </fieldset>
  </Modal>;
}
