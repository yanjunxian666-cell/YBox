import { invoke } from "@tauri-apps/api/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Zap } from "lucide-react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { useWorkspace, type Accent } from "../stores/workspace";
import { api, isTauri } from "../services/tauri";
import { cn } from "../lib/utils";
import { AssistantSettings } from "../components/assistant";
import { Button } from "../components/ui/Button";
import { Input, Select } from "../components/ui/Input";

const accentOptions: { value: Accent; title: string; color: string }[] = [
  { value: "neutral", title: "墨黑", color: "#171717" },
  { value: "slate", title: "石板灰", color: "#475569" },
  { value: "indigo", title: "靛蓝", color: "#4f46e5" },
  { value: "blue", title: "蓝色", color: "#2459cd" },
  { value: "teal", title: "青色", color: "#087971" },
  { value: "green", title: "绿色", color: "#18733c" },
  { value: "amber", title: "琥珀", color: "#965a09" },
  { value: "orange", title: "橙色", color: "#b74312" },
  { value: "red", title: "红色", color: "#b32b35" },
  { value: "pink", title: "玫红", color: "#a82561" },
  { value: "purple", title: "紫色", color: "#7138b6" },
];

interface DesktopPreferences {
  tray_enabled: boolean;
  minimize_to_tray: boolean;
  launch_at_login: boolean;
}

interface DesktopDetails {
  preferences: DesktopPreferences;
  autostart_available: boolean;
  version: string;
}

const desktopKey = ["desktop-preferences"];

function SettingsCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-xl border border-border bg-panel p-4">
      <h2 className="pb-1 text-[15px] font-semibold">{title}</h2>
      <div className="divide-y divide-border">{children}</div>
    </section>
  );
}

function SettingsRow({ label, description, children }: { label: string; description?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-3 last:pb-1">
      <div className="min-w-0">
        <p className="text-xs font-medium">{label}</p>
        {description && <p className="mt-1 text-[11px] leading-5 text-muted-foreground">{description}</p>}
      </div>
      {children}
    </div>
  );
}

function Segments<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: ReadonlyArray<readonly [T, string]>;
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex shrink-0 divide-x divide-border overflow-hidden rounded-lg border border-border">
      {options.map(([id, title]) => <button type="button" key={id} aria-pressed={value === id} onClick={() => onChange(id)} className={cn(
        "h-8 px-3 text-xs transition-colors",
        value === id ? "bg-primary text-primary-foreground" : "hover:bg-muted",
      )}>{title}</button>)}
    </div>
  );
}

function Switch({ label, enabled, disabled, onChange }: { label: string; enabled: boolean; disabled: boolean; onChange: (enabled: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={enabled} aria-label={label} disabled={disabled} onClick={() => onChange(!enabled)} className={cn(
      "flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors disabled:opacity-45",
      enabled ? "bg-primary" : "bg-border-strong",
    )}>
      <span className={cn("size-4 rounded-full bg-white shadow-sm transition-transform", enabled && "translate-x-4")} />
    </button>
  );
}

export function SettingsPage() {
  const { theme, setTheme, accent, setAccent, navigationPosition, setNavigationPosition, pageSize, queryTimeout, defaultReadonly, setSettings } = useWorkspace();
  const client = useQueryClient();
  const native = isTauri();
  const desktop = useQuery({
    queryKey: desktopKey,
    queryFn: () => invoke<DesktopDetails>("get_desktop_preferences"),
    enabled: native,
  });
  const saveDesktop = useMutation({
    mutationFn: (preferences: DesktopPreferences) => invoke<DesktopPreferences>("save_desktop_preferences", { preferences }),
    onSuccess: (preferences) => client.setQueryData(desktopKey, (previous: DesktopDetails | undefined) => previous && { ...previous, preferences }),
    onError: (error) => toast.error("保存桌面设置失败", { description: String(error) }),
  });
  const preferences = desktop.data?.preferences;
  const setDesktopPreference = (key: keyof DesktopPreferences, value: boolean) => {
    if (preferences) saveDesktop.mutate({ ...preferences, [key]: value });
  };
  const disabled = !preferences || saveDesktop.isPending;

  return (
    <div className="@container h-full overflow-y-auto bg-panel">
      <div className="mx-auto max-w-[1240px] space-y-4 px-4 py-4 @min-[850px]:px-6">
        <div className="grid items-start gap-4 @min-[590px]:grid-cols-2">
          <SettingsCard title="外观">
            <SettingsRow label="主题模式" description="切换浅色、深色或跟随系统。">
              <Segments label="主题模式" value={theme} options={[["light", "浅色"], ["dark", "深色"], ["system", "跟随系统"]]} onChange={setTheme} />
            </SettingsRow>
            <SettingsRow label="主题配色" description="应用于按钮和选中项。">
              <div role="group" aria-label="主题配色" className="flex max-w-[300px] flex-wrap gap-1.5">
                {accentOptions.map(({ value, color, title }) => (
                  <button key={value} type="button" aria-label={title} title={title} aria-pressed={accent === value}
                    className={cn("size-[22px] rounded-full border-2 border-panel", accent === value && "ring-2 ring-foreground")}
                    style={{ backgroundColor: color }} onClick={() => setAccent(value)} />
                ))}
              </div>
            </SettingsRow>
            <SettingsRow label="导航布局" description="选择顶部导航或左侧导航。">
              <Segments label="导航布局" value={navigationPosition} options={[["top", "顶部"], ["side", "侧边"]]} onChange={setNavigationPosition} />
            </SettingsRow>
          </SettingsCard>
          <SettingsCard title="系统托盘">
            <SettingsRow label="启用系统托盘" description="在系统托盘或菜单栏显示 YBox。">
              <Switch label="启用系统托盘" enabled={Boolean(preferences?.tray_enabled)} disabled={disabled} onChange={(value) => setDesktopPreference("tray_enabled", value)} />
            </SettingsRow>
            <SettingsRow label="关闭时最小化到托盘" description="关闭窗口后可从托盘重新打开。">
              <Switch label="关闭时最小化到托盘" enabled={Boolean(preferences?.minimize_to_tray)} disabled={disabled || !preferences?.tray_enabled} onChange={(value) => setDesktopPreference("minimize_to_tray", value)} />
            </SettingsRow>
            <SettingsRow label="登录时启动" description={desktop.data?.autostart_available || !native ? "登录操作系统时启动 YBox。" : "此选项目前适用于 Windows。"}>
              <Switch label="登录时启动" enabled={Boolean(preferences?.launch_at_login)} disabled={disabled || !desktop.data?.autostart_available} onChange={(value) => setDesktopPreference("launch_at_login", value)} />
            </SettingsRow>
            {!native && <p className="mt-2 pt-2 text-[11px] text-muted-foreground">系统托盘与开机选项在桌面版可用。</p>}
            {desktop.error && <p role="alert" className="mt-2 pt-2 text-[11px] text-danger">{String(desktop.error)}</p>}
          </SettingsCard>
        </div>
        <AssistantSettings />
        <SettingsCard title="数据库偏好">
          <SettingsRow label="默认每页行数">
            <Select aria-label="默认每页行数" value={pageSize} onChange={(event) => setSettings({ pageSize: Number(event.target.value) })}>
              {[25, 50, 100, 200, 500].map((value) => <option key={value} value={value}>{value} 行</option>)}
            </Select>
          </SettingsRow>
          <SettingsRow label="默认查询超时" description="单位为秒。">
            <Input type="number" aria-label="默认查询超时" min={1} max={3600} value={queryTimeout} className="w-24"
              onChange={(event) => {
                if (event.target.validity.valid && event.target.valueAsNumber >= 1) setSettings({ queryTimeout: event.target.valueAsNumber });
              }} />
          </SettingsRow>
          <SettingsRow label="新连接默认只读">
            <Switch label="新连接默认只读" enabled={defaultReadonly} disabled={false} onChange={(value) => setSettings({ defaultReadonly: value })} />
          </SettingsRow>
          {native && <div className="flex justify-end pt-3">
            <Button onClick={() => void api.setSetting("database_preferences", { pageSize, queryTimeout, defaultReadonly }).then(
              () => toast.success("数据库偏好已保存"), (error) => toast.error("保存失败", { description: String(error) }),
            )}>保存数据库偏好</Button>
          </div>}
        </SettingsCard>
        <SettingsCard title="关于 YBox">
          <div className="flex items-center gap-3 pt-2">
            <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-foreground text-background"><Zap className="size-4.5" /></span>
            <div>
              <p className="text-sm font-semibold">YBox{desktop.data?.version && <span className="ml-2 text-xs font-normal text-muted-foreground">v{desktop.data.version}</span>}</p>
              <p className="mt-1 text-[11px] text-muted-foreground">本地开发工作台，连接凭据与 AI 密钥通过系统凭据管理器存储。</p>
            </div>
          </div>
        </SettingsCard>
      </div>
    </div>
  );
}
