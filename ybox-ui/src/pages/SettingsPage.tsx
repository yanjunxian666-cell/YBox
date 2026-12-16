import { invoke } from "@tauri-apps/api/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  Database,
  Info,
  Monitor,
  Moon,
  Palette,
  Search,
  Settings,
  Sparkles,
  Sun,
  X,
  Zap,
} from "lucide-react";
import { useState, type ReactNode } from "react";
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

const categories = [
  { id: "appearance", label: "外观", icon: Palette },
  { id: "desktop", label: "常规与托盘", icon: Monitor },
  { id: "database", label: "数据库", icon: Database },
  { id: "assistant", label: "AI 助手", icon: Sparkles },
  { id: "about", label: "关于我们", icon: Info },
] as const;

type SettingsCategory = (typeof categories)[number]["id"];
type ThemeChoice = "light" | "dark" | "system";
type NavigationLayout = "top" | "side";

const themeOptions: { value: ThemeChoice; label: string; icon: typeof Sun }[] = [
  { value: "light", label: "亮色", icon: Sun },
  { value: "dark", label: "暗色", icon: Moon },
  { value: "system", label: "跟随系统", icon: Monitor },
];

const layoutOptions: { value: NavigationLayout; title: string; description: string }[] = [
  { value: "top", title: "顶部导航", description: "为表格和编辑器留出更多宽度" },
  { value: "side", title: "侧边导航", description: "从左侧快速切换工作模块" },
];

const searchableSettings: { category: SettingsCategory; key: string; title: string; keywords: string }[] = [
  { category: "appearance", key: "theme", title: "主题", keywords: "外观 主题 主题模式 亮色 暗色 深色 跟随系统 模式" },
  { category: "appearance", key: "accent", title: "配色主题", keywords: "外观 配色主题 主题配色 强调色 按钮 开关 选中高亮 颜色 墨黑 石板灰 靛蓝 蓝色 青色 绿色 琥珀 橙色 红色 玫红 紫色" },
  { category: "appearance", key: "layout", title: "界面布局", keywords: "外观 界面布局 导航布局 顶部导航 侧边导航 导航" },
  { category: "desktop", key: "tray_enabled", title: "启用系统托盘", keywords: "常规与托盘 系统托盘 任务栏 菜单栏 图标" },
  { category: "desktop", key: "minimize_to_tray", title: "关闭时最小化到托盘", keywords: "常规与托盘 最小化到托盘 关闭窗口 关闭 后台 托盘" },
  { category: "desktop", key: "launch_at_login", title: "开机自启动", keywords: "常规与托盘 开机自启动 登录时启动 自启动 登录 启动" },
  { category: "database", key: "page_size", title: "默认每页行数", keywords: "数据库 默认每页行数 分页 数据表 行数 每页" },
  { category: "database", key: "query_timeout", title: "默认查询超时", keywords: "数据库 默认查询超时 超时 查询 秒" },
  { category: "database", key: "default_readonly", title: "新连接默认只读", keywords: "数据库 新连接默认只读 只读 保护 连接" },
  { category: "assistant", key: "assistant", title: "AI 配置", keywords: "AI 助手 服务商 Base URL 模型 API Key 密钥 对话 DeepSeek OpenAI 通义千问" },
  { category: "about", key: "about", title: "关于 YBox", keywords: "关于我们 关于 版本 YBox 技术栈 本地数据" },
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

function SettingsCard({ children }: { children: ReactNode }) {
  return (
    <div className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-panel">
      {children}
    </div>
  );
}

function SettingsSection({ title, aside, children }: { title?: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="px-5 py-4">
      {(title || aside) && (
        <div className="mb-3 flex items-center justify-between gap-3">
          {title ? <h2 className="text-[13px] font-semibold">{title}</h2> : <span />}
          {aside && <span className="text-[11px] text-muted-foreground">{aside}</span>}
        </div>
      )}
      {children}
    </section>
  );
}

function SettingRow({ label, description, children }: { label: string; description?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3.5 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium leading-5">{label}</p>
        {description && <p className="mt-0.5 text-[11px] leading-[18px] text-muted-foreground">{description}</p>}
      </div>
      {children}
    </div>
  );
}

function Switch({ label, enabled, disabled, onChange }: { label: string; enabled: boolean; disabled?: boolean; onChange: (enabled: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!enabled)}
      className={cn(
        "flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors disabled:opacity-45",
        enabled ? "bg-primary" : "bg-border-strong",
      )}
    >
      <span className={cn("size-5 rounded-full bg-primary-foreground shadow-sm transition-transform", enabled && "translate-x-5")} />
    </button>
  );
}

function MiniWindow({ dark }: { dark: boolean }) {
  const line = dark ? "bg-white/15" : "bg-black/10";
  const strong = dark ? "bg-white/35" : "bg-black/25";
  return (
    <div className={cn(
      "flex h-[58px] w-[74%] min-w-[110px] overflow-hidden rounded-md border shadow-sm",
      dark ? "border-white/10 bg-[#26262a]" : "border-black/[0.06] bg-white",
    )}>
      <div className={cn("flex w-[27%] flex-col gap-1 p-1.5", dark ? "bg-[#1b1b1e]" : "bg-[#f3f3f5]")}>
        <div className={cn("h-1 w-2/3 rounded-full", strong)} />
        <div className={cn("h-1 w-full rounded-full", line)} />
        <div className={cn("h-1 w-3/4 rounded-full", line)} />
        <div className={cn("h-1 w-5/6 rounded-full", line)} />
      </div>
      <div className="flex flex-1 flex-col gap-1 p-1.5">
        <div className="flex items-center gap-0.5">
          <span className="size-1 rounded-full bg-[#ff5f57]" />
          <span className="size-1 rounded-full bg-[#febc2e]" />
          <span className="size-1 rounded-full bg-[#28c840]" />
        </div>
        <div className={cn("h-1 w-1/2 rounded-full", strong)} />
        <div className={cn("flex-1 rounded-sm border p-1", dark ? "border-white/10 bg-white/[0.04]" : "border-black/5 bg-[#f7f7f9]")}>
          <div className={cn("h-1 w-2/3 rounded-full", line)} />
          <div className={cn("mt-1 h-1 w-1/2 rounded-full", line)} />
        </div>
      </div>
    </div>
  );
}

function MiniScene({ dark }: { dark: boolean }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center">
      <MiniWindow dark={dark} />
    </div>
  );
}

function ThemeScene({ choice }: { choice: ThemeChoice }) {
  if (choice === "system") {
    return (
      <div className="absolute inset-0 bg-[#f0f0f2]">
        <MiniScene dark={false} />
        <div className="absolute inset-0 bg-[#2b2b2f]" style={{ clipPath: "polygon(64% 0, 100% 0, 100% 100%, 44% 100%)" }}>
          <MiniScene dark />
        </div>
      </div>
    );
  }
  const dark = choice === "dark";
  return (
    <div className={cn("absolute inset-0", dark ? "bg-[#2b2b2f]" : "bg-[#f0f0f2]")}>
      <MiniScene dark={dark} />
    </div>
  );
}

function ThemePicker({ value, onChange }: { value: ThemeChoice; onChange: (value: ThemeChoice) => void }) {
  return (
    <div role="radiogroup" aria-label="主题" className="grid gap-3 @min-[480px]:grid-cols-3">
      {themeOptions.map(({ value: id, label, icon: Icon }) => {
        const selected = value === id;
        const dark = id === "dark";
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(id)}
            className={cn(
              "overflow-hidden rounded-xl border-2 text-left transition-colors",
              selected ? "border-foreground" : "border-border hover:border-border-strong",
            )}
          >
            <div className={cn("relative h-[86px] overflow-hidden", dark ? "bg-[#2b2b2f]" : "bg-[#f0f0f2]")}>
              <ThemeScene choice={id} />
            </div>
            <div className={cn(
              "flex items-center justify-between gap-2 px-3 py-2.5",
              dark ? "bg-[#2b2b2f] text-neutral-100" : "bg-[#f0f0f2] text-neutral-800",
            )}>
              <span className="flex items-center gap-1.5 text-xs font-medium"><Icon className="size-3.5" />{label}</span>
              {selected && (
                <span className={cn(
                  "grid size-4 shrink-0 place-items-center rounded-full",
                  dark ? "bg-white text-neutral-900" : "bg-neutral-900 text-white",
                )}>
                  <Check className="size-2.5" strokeWidth={3} />
                </span>
              )}
            </div>
          </button>
        );
      })}
    </div>
  );
}

function AccentPicker({ value, onChange }: { value: Accent; onChange: (value: Accent) => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 rounded-xl border border-border px-3.5 py-3">
      <div role="radiogroup" aria-label="配色主题" className="flex flex-wrap items-center gap-3">
        {accentOptions.map(({ value: id, color, title }) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={value === id}
            aria-label={title}
            title={title}
            onClick={() => onChange(id)}
            className={cn(
              "size-5 rounded-full transition-transform hover:scale-110",
              value === id ? "ring-2 ring-foreground ring-offset-2 ring-offset-panel" : "ring-1 ring-black/10 ring-inset",
            )}
            style={{ backgroundColor: color }}
          />
        ))}
      </div>
      <p className="text-[11px] text-muted-foreground">用于按钮、开关和选中高亮的强调色</p>
    </div>
  );
}

function LayoutThumb({ kind }: { kind: NavigationLayout }) {
  return (
    <span className="flex h-9 w-12 shrink-0 overflow-hidden rounded-md border border-border bg-panel-subtle p-1" aria-hidden="true">
      {kind === "side" && <span className="mr-1 h-full w-1.5 rounded-sm bg-foreground/80" />}
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        {kind === "top" && <span className="h-1.5 w-full rounded-sm bg-foreground/80" />}
        <span className="h-1.5 w-2/3 rounded-sm bg-muted-foreground/25" />
        <span className="flex-1 rounded-sm bg-muted-foreground/15" />
      </span>
    </span>
  );
}

function LayoutPicker({ value, onChange }: { value: NavigationLayout; onChange: (value: NavigationLayout) => void }) {
  return (
    <div role="radiogroup" aria-label="界面布局" className="grid gap-3 @min-[460px]:grid-cols-2">
      {layoutOptions.map((option) => {
        const selected = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(option.value)}
            className={cn(
              "flex items-center gap-3 rounded-xl border-2 px-3 py-3 text-left transition-colors",
              selected ? "border-foreground bg-panel-subtle" : "border-border hover:border-border-strong",
            )}
          >
            <LayoutThumb kind={option.value} />
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-medium leading-5">{option.title}</span>
              <span className="mt-0.5 block text-[11px] leading-4 text-muted-foreground">{option.description}</span>
            </span>
            {selected && (
              <span className="grid size-5 shrink-0 place-items-center rounded-full bg-foreground text-background">
                <Check className="size-3" strokeWidth={3} />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function SettingsPage() {
  const { theme, setTheme, accent, setAccent, navigationPosition, setNavigationPosition, pageSize, queryTimeout, defaultReadonly, setSettings } = useWorkspace();
  const client = useQueryClient();
  const native = isTauri();
  const [category, setCategory] = useState<SettingsCategory>("appearance");
  const [query, setQuery] = useState("");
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
  const version = desktop.data?.version;
  const term = query.trim().toLowerCase();
  const activeCategory = categories.find((item) => item.id === category) ?? categories[0];
  const accentLabel = accentOptions.find((item) => item.value === accent)?.title ?? "";

  async function saveDatabasePreferences() {
    try {
      await api.setSetting("database_preferences", { pageSize, queryTimeout, defaultReadonly });
      toast.success("数据库偏好已保存");
    } catch (error) {
      toast.error("保存失败", { description: String(error) });
    }
  }

  const themeBlock = (
    <SettingsSection title="主题">
      <ThemePicker value={theme} onChange={setTheme} />
    </SettingsSection>
  );
  const accentBlock = (
    <SettingsSection title="配色主题" aside={accentLabel}>
      <AccentPicker value={accent} onChange={setAccent} />
    </SettingsSection>
  );
  const layoutBlock = (
    <SettingsSection title="界面布局">
      <LayoutPicker value={navigationPosition} onChange={setNavigationPosition} />
    </SettingsSection>
  );

  const trayRow = (
    <SettingRow label="启用系统托盘" description="在任务栏或菜单栏显示图标，关闭窗口后可随时唤回。">
      <Switch label="启用系统托盘" enabled={Boolean(preferences?.tray_enabled)} disabled={disabled} onChange={(value) => setDesktopPreference("tray_enabled", value)} />
    </SettingRow>
  );
  const minimizeRow = (
    <SettingRow label="关闭时最小化到托盘" description="点击窗口关闭按钮时隐藏到托盘而非退出应用。">
      <Switch label="关闭时最小化到托盘" enabled={Boolean(preferences?.minimize_to_tray)} disabled={disabled || !preferences?.tray_enabled} onChange={(value) => setDesktopPreference("minimize_to_tray", value)} />
    </SettingRow>
  );
  const launchRow = (
    <SettingRow label="开机自启动" description={desktop.data?.autostart_available || !native ? "登录操作系统后自动启动 YBox。" : "此选项目前仅适用于 Windows。"}>
      <Switch label="开机自启动" enabled={Boolean(preferences?.launch_at_login)} disabled={disabled || !desktop.data?.autostart_available} onChange={(value) => setDesktopPreference("launch_at_login", value)} />
    </SettingRow>
  );

  const pageSizeRow = (
    <SettingRow label="默认每页行数" description="打开数据表时默认加载的行数，可在页面内临时调整。">
      <Select aria-label="默认每页行数" value={pageSize} onChange={(event) => setSettings({ pageSize: Number(event.target.value) })}>
        {[25, 50, 100, 200, 500].map((value) => <option key={value} value={value}>{value} 行</option>)}
      </Select>
    </SettingRow>
  );
  const timeoutRow = (
    <SettingRow label="默认查询超时" description="SQL 执行的最长等待时间，单位为秒。">
      <Input
        type="number"
        aria-label="默认查询超时"
        min={1}
        max={3600}
        value={queryTimeout}
        className="w-24"
        onChange={(event) => {
          if (event.target.validity.valid && event.target.valueAsNumber >= 1) setSettings({ queryTimeout: event.target.valueAsNumber });
        }}
      />
    </SettingRow>
  );
  const readonlyBlock = (
    <SettingsSection title="连接保护">
      <div className="divide-y divide-border">
        <SettingRow label="新连接默认只读" description="新建连接时默认开启只读开关，不会修改已有连接。">
          <Switch label="新连接默认只读" enabled={defaultReadonly} onChange={(value) => setSettings({ defaultReadonly: value })} />
        </SettingRow>
      </div>
      <p className="mt-3 text-[11px] leading-5 text-muted-foreground">只读是后端保护：只读连接会拒绝写入和结构变更，SQLite 还会以只读方式打开文件。</p>
    </SettingsSection>
  );
  const saveDatabaseBlock = native ? (
    <SettingsSection>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[11px] leading-5 text-muted-foreground">将当前偏好同步保存到本机配置。</p>
        <Button size="sm" onClick={() => void saveDatabasePreferences()}>保存数据库偏好</Button>
      </div>
    </SettingsSection>
  ) : null;

  const aboutCard = (
    <SettingsCard>
      <SettingsSection>
        <div className="flex items-center gap-3">
          <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-foreground text-background"><Zap className="size-5" /></span>
          <div className="min-w-0">
            <p className="text-sm font-semibold leading-5">
              YBox{version && <span className="ml-2 text-xs font-normal text-muted-foreground">v{version}</span>}
            </p>
            <p className="mt-0.5 text-[11px] leading-5 text-muted-foreground">本地开发工作台，连接凭据与 AI 密钥通过系统凭据管理器存储。</p>
          </div>
        </div>
      </SettingsSection>
      <SettingsSection>
        <div className="divide-y divide-border">
          <SettingRow label="版本" description="当前安装的 YBox 桌面版本。">
            <span className="text-xs text-muted-foreground">{version ? `v${version}` : "—"}</span>
          </SettingRow>
          <SettingRow label="本地数据" description="连接配置、SQL 历史、工作区快照和设置保存在本机 ybox.db；数据库密码和 AI 密钥保存在系统凭据管理器。" />
          <SettingRow label="技术栈" description="Tauri 2、React、Rust。" />
        </div>
      </SettingsSection>
    </SettingsCard>
  );

  const desktopContent = (
    <div className="space-y-3">
      <SettingsCard>
        <SettingsSection>
          <div className="divide-y divide-border">
            {trayRow}
            {minimizeRow}
            {launchRow}
          </div>
        </SettingsSection>
      </SettingsCard>
      <p className="text-[11px] leading-5 text-muted-foreground">左键单击托盘图标恢复窗口，右键打开快捷菜单。最小化到托盘后应用仍在后台运行，可从托盘重新打开。</p>
      {!native && <p className="text-[11px] leading-5 text-muted-foreground">系统托盘与开机启动选项在桌面应用中可用。</p>}
      {desktop.error && <p role="alert" className="text-[11px] text-danger">{String(desktop.error)}</p>}
    </div>
  );

  const databaseContent = (
    <div className="space-y-3">
      <SettingsCard>
        <SettingsSection title="数据浏览">
          <div className="divide-y divide-border">
            {pageSizeRow}
            {timeoutRow}
          </div>
        </SettingsSection>
        {readonlyBlock}
        {saveDatabaseBlock}
      </SettingsCard>
    </div>
  );

  const groups = term
    ? categories
      .map((item) => ({
        category: item,
        hits: searchableSettings.filter((hit) =>
          hit.category === item.id
          && (hit.title.toLowerCase().includes(term)
            || hit.keywords.toLowerCase().includes(term)
            || item.label.toLowerCase().includes(term))),
      }))
      .filter((group) => group.hits.length > 0)
    : [];

  return (
    <div className="flex h-full min-h-0 bg-panel">
      <aside className="flex w-[200px] shrink-0 flex-col overflow-y-auto px-3 py-4">
        <div className="mb-3 flex items-center gap-2 px-2.5 text-[13px] font-semibold">
          <Settings className="size-4 shrink-0" />设置
        </div>
        <nav aria-label="设置分类" className="space-y-0.5">
          {categories.map(({ id, label, icon: Icon }) => {
            const active = !term && category === id;
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => {
                  setCategory(id);
                  setQuery("");
                }}
                className={cn(
                  "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors",
                  active ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                <Icon className="size-4 shrink-0" />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </nav>
      </aside>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="@container mx-auto max-w-[860px] px-6 py-5 pb-12">
          <header className="mb-5 flex items-center justify-between gap-4">
            <h1 className="truncate text-[18px] font-semibold tracking-tight">{term ? "搜索设置" : activeCategory.label}</h1>
            <div className="relative w-48 shrink-0 @min-[640px]:w-60">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索设置"
                aria-label="搜索设置"
                className="h-8 pr-7 pl-8"
              />
              {query && (
                <button
                  type="button"
                  aria-label="清空搜索"
                  onClick={() => setQuery("")}
                  className="absolute top-1/2 right-1.5 grid size-5 -translate-y-1/2 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          </header>

          {term ? (
            groups.length > 0 ? (
              <div className="space-y-6">
                {groups.map(({ category: groupCategory, hits }) => {
                  const hitKeys = new Set(hits.map((hit) => hit.key));
                  const has = (key: string) => hitKeys.has(key);
                  return (
                    <section key={groupCategory.id} aria-label={groupCategory.label}>
                      <h2 className="mb-2 text-[11px] font-medium text-muted-foreground">{groupCategory.label}</h2>
                      {groupCategory.id === "appearance" && (
                        <SettingsCard>
                          {has("theme") && themeBlock}
                          {has("accent") && accentBlock}
                          {has("layout") && layoutBlock}
                        </SettingsCard>
                      )}
                      {groupCategory.id === "desktop" && (
                        <SettingsCard>
                          <SettingsSection>
                            <div className="divide-y divide-border">
                              {has("tray_enabled") && trayRow}
                              {has("minimize_to_tray") && minimizeRow}
                              {has("launch_at_login") && launchRow}
                            </div>
                          </SettingsSection>
                        </SettingsCard>
                      )}
                      {groupCategory.id === "database" && (
                        <SettingsCard>
                          {(has("page_size") || has("query_timeout")) && (
                            <SettingsSection title="数据浏览">
                              <div className="divide-y divide-border">
                                {has("page_size") && pageSizeRow}
                                {has("query_timeout") && timeoutRow}
                              </div>
                            </SettingsSection>
                          )}
                          {has("default_readonly") && readonlyBlock}
                        </SettingsCard>
                      )}
                      {groupCategory.id === "assistant" && <AssistantSettings />}
                      {groupCategory.id === "about" && aboutCard}
                    </section>
                  );
                })}
              </div>
            ) : (
              <p className="rounded-2xl border border-dashed border-border px-4 py-12 text-center text-xs text-muted-foreground">
                没有匹配「{query.trim()}」的设置
              </p>
            )
          ) : activeCategory.id === "appearance" ? (
            <SettingsCard>
              {themeBlock}
              {accentBlock}
              {layoutBlock}
            </SettingsCard>
          ) : activeCategory.id === "desktop" ? (
            desktopContent
          ) : activeCategory.id === "database" ? (
            databaseContent
          ) : activeCategory.id === "assistant" ? (
            <AssistantSettings />
          ) : (
            aboutCard
          )}
        </div>
      </div>
    </div>
  );
}
