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
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import yboxLogo from "../assets/ybox-logo.png";
import { toast } from "sonner";
import { useWorkspace, type Accent } from "../stores/workspace";
import { translateText } from "@/i18n";
import { useRedisPermission, agentKey, permission } from "@/features/redis/redis-api";
import { api, isTauri } from "../services/tauri";
import { cn } from "../lib/utils";
import { AssistantSettings } from "@/features/assistant";
import { formatSql } from "@/features/sql-workspace/sql-utils";
import { Button } from "../components/ui/Button";
import { Input, Select } from "../components/ui/Input";
import { terminalThemes, type TerminalThemeId } from "@/features/operations/terminal-themes";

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

export type SettingsCategory = (typeof categories)[number]["id"];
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
  { category: "desktop", key: "language", title: "语言", keywords: "常规与托盘 语言 界面语言 中文 英文 英语 language interface Chinese English locale" },
  { category: "appearance", key: "theme", title: "主题", keywords: "外观 主题 主题模式 亮色 暗色 深色 跟随系统 模式 appearance theme mode light dark system" },
  { category: "appearance", key: "accent", title: "配色主题", keywords: "外观 配色主题 主题配色 强调色 按钮 开关 选中高亮 颜色 墨黑 石板灰 靛蓝 蓝色 青色 绿色 琥珀 橙色 红色 玫红 紫色 accent color colors palette" },
  { category: "appearance", key: "typography", title: "字体与字号", keywords: "界面字号 表格字号 数据库表格 查询结果 等宽字体 字体大小 typography font size mono monospace" },
  { category: "appearance", key: "layout", title: "界面布局", keywords: "外观 界面布局 导航布局 顶部导航 侧边导航 导航 layout navigation top side" },
  { category: "appearance", key: "terminal_theme", title: "终端风格", keywords: "外观 终端 终端风格 终端主题 经典黑绿 黑客 现代深色 深灰 玻璃拟态 半透明 模糊 复古琥珀 橙黄 terminal theme dark glass amber classic" },
  { category: "desktop", key: "tray_enabled", title: "启用系统托盘", keywords: "常规与托盘 系统托盘 任务栏 菜单栏 图标 tray system taskbar icon" },
  { category: "desktop", key: "minimize_to_tray", title: "关闭时最小化到托盘", keywords: "常规与托盘 最小化到托盘 关闭窗口 关闭 后台 托盘 minimize tray close window background" },
  { category: "desktop", key: "launch_at_login", title: "开机自启动", keywords: "常规与托盘 开机自启动 登录时启动 自启动 登录 启动 startup launch login autostart" },
  { category: "database", key: "show_table_comments", title: "显示表注释", keywords: "数据库 表与查询结果 显示表注释 注释 表名 悬停 搜索 table comments comment tooltip" },
  { category: "database", key: "show_field_types", title: "显示字段类型", keywords: "数据库 表与查询结果 显示字段类型 字段类型 数据表 结果表头 悬停 column types field type header" },
  { category: "database", key: "confirm_query", title: "AI SQL 二次确认 · 查询", keywords: "数据库 AI SQL 二次确认 查询 SELECT SHOW DESC 只读 确认 弹窗 confirm query read only dialog" },
  { category: "database", key: "confirm_insert", title: "AI SQL 二次确认 · 新增", keywords: "数据库 AI SQL 二次确认 新增 INSERT INTO 插入 确认 弹窗 confirm insert" },
  { category: "database", key: "confirm_update", title: "AI SQL 二次确认 · 修改", keywords: "数据库 AI SQL 二次确认 修改 UPDATE 更新 确认 弹窗 confirm update" },
  { category: "database", key: "confirm_delete", title: "AI SQL 二次确认 · 删除", keywords: "数据库 AI SQL 二次确认 删除 DELETE FROM 确认 弹窗 confirm delete" },
  { category: "database", key: "redis_auto", title: "Redis 自动执行", keywords: "数据库 Redis 自动执行 只读命令 GET TTL redis auto execute read-only commands" },
  { category: "database", key: "editor_font_size", title: "编辑器字号", keywords: "数据库 SQL 编辑器 编辑器字号 字号 字体 px editor font size" },
  { category: "database", key: "editor_line_numbers", title: "显示行号", keywords: "数据库 SQL 编辑器 显示行号 行号 editor line numbers" },
  { category: "database", key: "editor_highlight_line", title: "高亮当前行", keywords: "数据库 SQL 编辑器 高亮当前行 当前行 光标 highlight current line cursor" },
  { category: "database", key: "editor_word_wrap", title: "自动换行", keywords: "数据库 SQL 编辑器 自动换行 折行 editor word wrap" },
  { category: "database", key: "editor_auto_complete", title: "自动补全", keywords: "数据库 SQL 编辑器 自动补全 补全 提示 表名 字段 关键字 editor autocomplete suggestions" },
  { category: "database", key: "format_keyword_case", title: "SQL 格式化 · 关键字大小写", keywords: "数据库 SQL 格式化 关键字大小写 大小写 大写 小写 SELECT 预览 format keyword case upper lower" },
  { category: "database", key: "format_indent_size", title: "SQL 格式化 · 缩进宽度", keywords: "数据库 SQL 格式化 缩进宽度 缩进 空格 预览 format indent size spaces" },
  { category: "database", key: "page_size", title: "默认每页行数", keywords: "数据库 默认每页行数 分页 数据表 行数 每页 page size rows pagination" },
  { category: "database", key: "query_timeout", title: "默认查询超时", keywords: "数据库 默认查询超时 超时 查询 秒 query timeout seconds" },
  { category: "database", key: "default_readonly", title: "新连接默认只读", keywords: "数据库 新连接默认只读 只读 保护 连接 read-only readonly protection connection" },
  { category: "assistant", key: "assistant", title: "AI 配置", keywords: "AI 助手 服务商 Base URL 模型 API Key 密钥 对话 DeepSeek OpenAI 通义千问 provider model api key chat qwen" },
  { category: "about", key: "about", title: "关于 YBox", keywords: "关于我们 关于 版本 YBox 技术栈 本地数据 快捷键 Docker AI 语音 工作模块 about version tech stack local data shortcuts" },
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
          {title ? <h2 className="text-xs font-semibold">{title}</h2> : <span />}
          {aside && <span className="text-caption text-muted-foreground">{aside}</span>}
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
        <p className="text-xs font-medium leading-5">{label}</p>
        {description && <p className="mt-0.5 text-caption leading-[18px] text-muted-foreground">{description}</p>}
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
      <p className="text-caption text-muted-foreground">用于按钮、开关和选中高亮的强调色</p>
    </div>
  );
}

function TerminalThemePicker({ value, onChange }: { value: TerminalThemeId; onChange: (value: TerminalThemeId) => void }) {
  return (
    <div role="radiogroup" aria-label="终端风格" className="grid gap-3 @min-[560px]:grid-cols-2">
      {terminalThemes.map((theme) => {
        const selected = value === theme.id;
        const glass = theme.id === "glass";
        return (
          <button
            key={theme.id}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={theme.label}
            onClick={() => onChange(theme.id)}
            className={cn(
              "overflow-hidden rounded-xl border-2 text-left transition-colors",
              selected ? "border-foreground" : "border-border hover:border-border-strong",
            )}
          >
            <div
              className={cn(
                "terminal-surface relative h-[74px] overflow-hidden p-3 font-mono text-[11px] leading-4",
                `terminal-surface-${theme.id}`,
              )}
              style={{ color: theme.preview.foreground, fontWeight: theme.fontWeight }}
            >
              <div
                className={cn(
                  "terminal-screen-frame relative z-10 h-full overflow-hidden px-2 py-1.5",
                  glass && "terminal-glass-frame",
                )}
              >
                <div className="terminal-sample">
                  <p>
                    <span style={{ color: theme.preview.accent }}>ubuntu@ybox</span>:~$ ls
                  </p>
                  <p className="opacity-80">deploy  logs  readme.md</p>
                </div>
              </div>
            </div>
            <div className="flex items-center justify-between gap-2 px-3 py-2.5">
              <span className="min-w-0">
                <span className="block text-xs font-medium leading-5">{theme.label}</span>
                <span className="block truncate text-caption text-muted-foreground">{theme.description}</span>
              </span>
              {selected && (
                <span className="grid size-4 shrink-0 place-items-center rounded-full bg-foreground text-background">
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
              <span className="mt-0.5 block text-caption leading-4 text-muted-foreground">{option.description}</span>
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

export function SettingsPage({ category: controlledCategory, onCategoryChange }: {
  category?: SettingsCategory;
  onCategoryChange?: (category: SettingsCategory) => void;
} = {}) {
  const {
    theme, setTheme, accent, setAccent, navigationPosition, setNavigationPosition,
    uiFontSize, tableFontSize, tableMonospace,
    pageSize, queryTimeout, defaultReadonly,
    showTableComments, showFieldTypes,
    confirmSqlQuery, confirmSqlInsert, confirmSqlUpdate, confirmSqlDelete,
    editorFontSize, editorLineNumbers, editorHighlightLine, editorWordWrap, editorAutoComplete,
    formatKeywordCase, formatIndentSize, terminalTheme,
    language, setLanguage,
    setSettings,
  } = useWorkspace();
  const client = useQueryClient();
  const native = isTauri();
  const [localCategory, setLocalCategory] = useState<SettingsCategory>("appearance");
  const category = controlledCategory ?? localCategory;
  const setCategory = (next: SettingsCategory) => {
    if (onCategoryChange) onCategoryChange(next);
    else setLocalCategory(next);
  };
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (controlledCategory) setQuery("");
  }, [controlledCategory]);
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
      await api.setSetting("database_preferences", {
        pageSize,
        queryTimeout,
        defaultReadonly,
        showTableComments,
        showFieldTypes,
        confirmSqlQuery,
        confirmSqlInsert,
        confirmSqlUpdate,
        confirmSqlDelete,
        editorFontSize,
        editorLineNumbers,
        editorHighlightLine,
        editorWordWrap,
        editorAutoComplete,
        formatKeywordCase,
        formatIndentSize,
      });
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
  const typographyBlock = (
    <SettingsSection title="字体与字号">
      <div className="divide-y divide-border">
        <SettingRow label="界面字号" description="调整导航、工具栏、表单和正文。">
          <Select aria-label="界面字号" value={uiFontSize} onChange={e => setSettings({ uiFontSize: Number(e.target.value) })}>
            {[12, 13, 14, 15].map(size => <option key={size} value={size}>{size} px{size === 13 ? "（默认）" : ""}</option>)}
          </Select>
        </SettingRow>
        <SettingRow label="表格字号" description="调整数据浏览、SQL 查询结果、表结构和数据库概览。">
          <Select aria-label="表格字号" value={tableFontSize} onChange={e => setSettings({ tableFontSize: Number(e.target.value) })}>
            {[12, 13, 14, 15, 16, 17, 18].map(size => <option key={size} value={size}>{size} px{size === 14 ? "（默认）" : ""}</option>)}
          </Select>
        </SettingRow>
        <SettingRow label="单元格使用等宽字体" description="方便核对编号、时间和长串字符。SQL 编辑器字号在数据库设置中单独调整。">
          <Switch label="单元格使用等宽字体" enabled={tableMonospace} onChange={tableMonospace => setSettings({ tableMonospace })} />
        </SettingRow>
      </div>
      <div className="mt-3 overflow-x-auto rounded-lg border border-border">
        <table aria-label="表格字体预览" className="db-table w-full text-left">
          <thead className="bg-panel-subtle"><tr>
            <th className="px-3 py-2 font-semibold">订单编号</th>
            <th className="px-3 py-2 font-semibold">商品名称</th>
            <th className="px-3 py-2 text-right font-semibold">金额</th>
          </tr></thead>
          <tbody className="whitespace-nowrap">
            <tr className="border-t border-border">
              <td className="db-cell px-3 py-2">YX-00128</td>
              <td className="db-cell px-3 py-2">无线键盘 Pro</td>
              <td className="db-cell px-3 py-2 text-right">1,280.00</td>
            </tr>
            <tr className="border-t border-border">
              <td className="db-cell px-3 py-2">YX-00129</td>
              <td className="db-cell px-3 py-2">扩展坞 USB-C</td>
              <td className="db-cell px-3 py-2 text-right">169.90</td>
            </tr>
          </tbody>
        </table>
      </div>
    </SettingsSection>
  );
  const layoutBlock = (
    <SettingsSection title="界面布局">
      <LayoutPicker value={navigationPosition} onChange={setNavigationPosition} />
    </SettingsSection>
  );
  const terminalThemeBlock = (
    <SettingsSection title="终端风格" aside={terminalThemes.find((item) => item.id === terminalTheme)?.label ?? ""}>
      <TerminalThemePicker value={terminalTheme} onChange={(value) => setSettings({ terminalTheme: value })} />
    </SettingsSection>
  );

  const languageBlock = (
    <SettingsSection title="语言">
      <SettingRow label="界面语言" description="选择界面显示语言，立即生效。">
        <Select
          aria-label="界面语言"
          value={language}
          onChange={(event) => setLanguage(event.target.value === "en" ? "en" : "zh")}
          className="min-w-[160px]"
        >
          <option value="zh">简体中文</option>
          <option value="en">English</option>
        </Select>
      </SettingRow>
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
        {[25, 50, 100, 200, 500].map((value) => <option key={value} value={value}>{`${value} 行`}</option>)}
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
  const showTableCommentsRow = (
    <SettingRow label="显示表注释" description="在左侧表名旁显示注释，支持按注释搜索，悬停可查看完整内容。">
      <Switch label="显示表注释" enabled={showTableComments} onChange={(value) => setSettings({ showTableComments: value })} />
    </SettingRow>
  );
  const showFieldTypesRow = (
    <SettingRow label="显示字段类型" description="在结果表头显示字段类型，关闭后仍可悬停查看。">
      <Switch label="显示字段类型" enabled={showFieldTypes} onChange={(value) => setSettings({ showFieldTypes: value })} />
    </SettingRow>
  );
  const tableDisplayBlock = (
    <SettingsSection title="表与查询结果">
      <div className="divide-y divide-border">
        {showTableCommentsRow}
        {showFieldTypesRow}
      </div>
    </SettingsSection>
  );

  const confirmQueryRow = (
    <SettingRow label="查询" description="SELECT、SHOW、DESC 等只读语句">
      <Switch label="查询" enabled={confirmSqlQuery} onChange={(value) => setSettings({ confirmSqlQuery: value })} />
    </SettingRow>
  );
  const confirmInsertRow = (
    <SettingRow label="新增" description="INSERT INTO 插入新记录">
      <Switch label="新增" enabled={confirmSqlInsert} onChange={(value) => setSettings({ confirmSqlInsert: value })} />
    </SettingRow>
  );
  const confirmUpdateRow = (
    <SettingRow label="修改" description="UPDATE 更新已有记录">
      <Switch label="修改" enabled={confirmSqlUpdate} onChange={(value) => setSettings({ confirmSqlUpdate: value })} />
    </SettingRow>
  );
  const confirmDeleteRow = (
    <SettingRow label="删除" description="DELETE FROM 删除记录">
      <Switch label="删除" enabled={confirmSqlDelete} onChange={(value) => setSettings({ confirmSqlDelete: value })} />
    </SettingRow>
  );
  const confirmNote = (
    <p className="mt-3 text-caption leading-5 text-muted-foreground">
      查询设置作用于 Agent 自动执行的只读查询；新增、修改、删除作用于手动执行 SQL 与 Agent 写入，关闭后将直接执行。结构变更、含写入的多语句和无法识别的操作仍需确认。Agent 查询结果摘要可能发送给 AI 服务。
    </p>
  );
  const confirmBlock = (
    <SettingsSection title="AI SQL 二次确认" aside="开启后，执行前弹窗确认">
      <div className="divide-y divide-border">
        {confirmQueryRow}
        {confirmInsertRow}
        {confirmUpdateRow}
        {confirmDeleteRow}
      </div>
      {confirmNote}
    </SettingsSection>
  );

  const redisPermission = useRedisPermission();
  const saveRedisPermission = useMutation({
    mutationFn: (value: boolean) => api.setSetting(permission, value),
    onSuccess: (_, value) => client.setQueryData(agentKey, value),
    onError: error => toast.error("Redis 设置保存失败", { description: String(error) }),
  });
  const redisRow = (
    <SettingRow label="Redis 只读命令" description="允许 Agent 在 Redis 页面执行 GET、TTL 等只读命令，命令和结果会发送给所选 AI 服务。">
      <Switch label="Redis 只读命令" enabled={redisPermission.data === true} disabled={!native || saveRedisPermission.isPending} onChange={v => saveRedisPermission.mutate(v)} />
    </SettingRow>
  );
  const redisBlock = (
    <SettingsSection title="Redis 自动执行">
      <div className="divide-y divide-border">{redisRow}</div>
    </SettingsSection>
  );

  const editorFontSizeRow = (
    <SettingRow label="编辑器字号" description="SQL 编辑器的默认字号。">
      <Select aria-label="编辑器字号" value={editorFontSize} onChange={(event) => setSettings({ editorFontSize: Number(event.target.value) })}>
        {[12, 13, 14, 15, 16].map((size) => <option key={size} value={size}>{size} px</option>)}
      </Select>
    </SettingRow>
  );
  const editorLineNumbersRow = (
    <SettingRow label="显示行号" description="在编辑器左侧显示行号，方便定位报错。">
      <Switch label="显示行号" enabled={editorLineNumbers} onChange={(value) => setSettings({ editorLineNumbers: value })} />
    </SettingRow>
  );
  const editorHighlightLineRow = (
    <SettingRow label="高亮当前行" description="用浅色背景标记光标所在行。">
      <Switch label="高亮当前行" enabled={editorHighlightLine} onChange={(value) => setSettings({ editorHighlightLine: value })} />
    </SettingRow>
  );
  const editorWordWrapRow = (
    <SettingRow label="自动换行" description="长语句随编辑区宽度折行，不改变 SQL 内容。">
      <Switch label="自动换行" enabled={editorWordWrap} onChange={(value) => setSettings({ editorWordWrap: value })} />
    </SettingRow>
  );
  const editorAutoCompleteRow = (
    <SettingRow label="自动补全" description="输入时提示表名、字段和关键字，关闭后仍可手动触发。">
      <Switch label="自动补全" enabled={editorAutoComplete} onChange={(value) => setSettings({ editorAutoComplete: value })} />
    </SettingRow>
  );
  const editorBlock = (
    <SettingsSection title="SQL 编辑器">
      <div className="divide-y divide-border">
        {editorFontSizeRow}
        {editorLineNumbersRow}
        {editorHighlightLineRow}
        {editorWordWrapRow}
        {editorAutoCompleteRow}
      </div>
    </SettingsSection>
  );

  const formatKeywordCaseRow = (
    <SettingRow label="关键字大小写" description="点击「格式化」时应用，保留表名和字段名的大小写。">
      <Select
        aria-label="关键字大小写"
        value={formatKeywordCase}
        onChange={(event) => setSettings({ formatKeywordCase: event.target.value === "lower" ? "lower" : "upper" })}
      >
        <option value="upper">大写 SELECT</option>
        <option value="lower">小写 select</option>
      </Select>
    </SettingRow>
  );
  const formatIndentSizeRow = (
    <SettingRow label="缩进宽度" description="用于编辑器缩进和 SQL 格式化。">
      <Select
        aria-label="缩进宽度"
        value={formatIndentSize}
        onChange={(event) => setSettings({ formatIndentSize: event.target.value === "4" ? 4 : 2 })}
      >
        <option value={2}>2 个空格</option>
        <option value={4}>4 个空格</option>
      </Select>
    </SettingRow>
  );
  const formatPreviewBlock = (
    <div className="mt-3 border-t border-border pt-3">
      <p className="mb-2 text-caption text-muted-foreground">格式化预览</p>
      <pre className="overflow-auto rounded-lg bg-panel-subtle px-3 py-2.5 font-mono text-caption leading-5 text-foreground">
        {formatSql("select id, title, price from products where stock > 0", { keywordCase: formatKeywordCase, indentSize: formatIndentSize })}
      </pre>
    </div>
  );
  const formatBlock = (
    <SettingsSection title="SQL 格式化">
      <div className="divide-y divide-border">
        {formatKeywordCaseRow}
        {formatIndentSizeRow}
      </div>
      {formatPreviewBlock}
    </SettingsSection>
  );

  const readonlyBlock = (
    <SettingsSection title="连接保护">
      <div className="divide-y divide-border">
        <SettingRow label="新连接默认只读" description="新建连接时默认开启只读开关，不会修改已有连接。">
          <Switch label="新连接默认只读" enabled={defaultReadonly} onChange={(value) => setSettings({ defaultReadonly: value })} />
        </SettingRow>
      </div>
      <p className="mt-3 text-caption leading-5 text-muted-foreground">只读是后端保护：只读连接会拒绝写入和结构变更，SQLite 还会以只读方式打开文件。</p>
    </SettingsSection>
  );
  const saveDatabaseBlock = native ? (
    <SettingsSection>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-caption leading-5 text-muted-foreground">将当前偏好同步保存到本机配置。</p>
        <Button size="sm" onClick={() => void saveDatabasePreferences()}>保存数据库偏好</Button>
      </div>
    </SettingsSection>
  ) : null;

  const aboutCard = (
    <SettingsCard>
      <SettingsSection>
        <div className="flex items-center gap-3">
          <img src={yboxLogo} alt="" className="size-11 shrink-0 rounded-xl" draggable={false} />
          <div className="min-w-0">
            <p className="text-sm font-semibold leading-5">
              YBox{version && <span className="ml-2 text-xs font-normal text-muted-foreground">v{version}</span>}
            </p>
            <p className="mt-0.5 text-caption leading-5 text-muted-foreground">本地开发工作台，连接凭据与 AI 密钥通过系统凭据管理器存储。</p>
          </div>
        </div>
      </SettingsSection>
      <SettingsSection>
        <div className="divide-y divide-border">
          <SettingRow label="版本" description="当前安装的 YBox 桌面版本。">
            <span className="text-xs text-muted-foreground">{version ? `v${version}` : "—"}</span>
          </SettingRow>
          <SettingRow label="本地数据" description="连接配置、SQL 历史、工作区快照和设置保存在本机 ybox.db；数据库密码和 AI 密钥保存在系统凭据管理器。" />
          <SettingRow label="工作模块" description="数据库与 SQL/Redis、Docker 虚拟环境与 Compose 项目、API 测试、服务器运维、工具箱，以及支持语音输入的 AI 对话。" />
          <SettingRow label="快捷键" description="Ctrl/Cmd+K 打开全局搜索；SQL 工作区用 F5 或 Ctrl/Cmd+Enter 执行；AI 输入用 Enter 发送、Shift+Enter 换行。" />
          <SettingRow label="技术栈" description="Tauri 2、React、Rust。" />
        </div>
      </SettingsSection>
    </SettingsCard>
  );

  const desktopContent = (
    <div className="space-y-3">
      <SettingsCard>{languageBlock}</SettingsCard>
      <SettingsCard>
        <SettingsSection>
          <div className="divide-y divide-border">
            {trayRow}
            {minimizeRow}
            {launchRow}
          </div>
        </SettingsSection>
      </SettingsCard>
      <p className="text-caption leading-5 text-muted-foreground">左键单击托盘图标恢复窗口，右键打开快捷菜单。最小化到托盘后应用仍在后台运行，可从托盘重新打开。</p>
      {!native && <p className="text-caption leading-5 text-muted-foreground">系统托盘与开机启动选项在桌面应用中可用。</p>}
      {desktop.error && <p role="alert" className="text-caption text-danger">{String(desktop.error)}</p>}
    </div>
  );

  const databaseContent = (
    <div className="space-y-3">
      <SettingsCard>
        {tableDisplayBlock}
        {confirmBlock}
        {redisBlock}
        {editorBlock}
        {formatBlock}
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
        hits: searchableSettings.filter((hit) => {
          if (hit.category !== item.id) return false;
          const translatedTitle = translateText(hit.title, language).toLowerCase();
          const translatedCategory = translateText(item.label, language).toLowerCase();
          return hit.title.toLowerCase().includes(term)
            || translatedTitle.includes(term)
            || hit.keywords.toLowerCase().includes(term)
            || item.label.toLowerCase().includes(term)
            || translatedCategory.includes(term);
        }),
      }))
      .filter((group) => group.hits.length > 0)
    : [];

  return (
    <div className="flex h-full min-h-0 bg-panel">
      <aside className="flex w-[200px] shrink-0 flex-col overflow-y-auto px-3 py-4">
        <div className="mb-3 flex items-center gap-2 px-2.5 text-xs font-semibold">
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
                  "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors",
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
                      <h2 className="mb-2 text-caption font-medium text-muted-foreground">{groupCategory.label}</h2>
                      {groupCategory.id === "appearance" && (
                        <SettingsCard>
                          {has("theme") && themeBlock}
                          {has("accent") && accentBlock}
                          {has("typography") && typographyBlock}
                          {has("layout") && layoutBlock}
                          {has("terminal_theme") && terminalThemeBlock}
                        </SettingsCard>
                      )}
                      {groupCategory.id === "desktop" && (
                        <SettingsCard>
                          {has("language") && languageBlock}
                          {(has("tray_enabled") || has("minimize_to_tray") || has("launch_at_login")) && (
                            <SettingsSection>
                              <div className="divide-y divide-border">
                                {has("tray_enabled") && trayRow}
                                {has("minimize_to_tray") && minimizeRow}
                                {has("launch_at_login") && launchRow}
                              </div>
                            </SettingsSection>
                          )}
                        </SettingsCard>
                      )}
                      {groupCategory.id === "database" && (
                        <SettingsCard>
                          {(has("show_table_comments") || has("show_field_types")) && (
                            <SettingsSection title="表与查询结果">
                              <div className="divide-y divide-border">
                                {has("show_table_comments") && showTableCommentsRow}
                                {has("show_field_types") && showFieldTypesRow}
                              </div>
                            </SettingsSection>
                          )}
                          {(has("confirm_query") || has("confirm_insert") || has("confirm_update") || has("confirm_delete")) && (
                            <SettingsSection title="AI SQL 二次确认" aside="开启后，执行前弹窗确认">
                              <div className="divide-y divide-border">
                                {has("confirm_query") && confirmQueryRow}
                                {has("confirm_insert") && confirmInsertRow}
                                {has("confirm_update") && confirmUpdateRow}
                                {has("confirm_delete") && confirmDeleteRow}
                              </div>
                              {confirmNote}
                            </SettingsSection>
                          )}
                          {has("redis_auto") && (
                            <SettingsSection title="Redis 自动执行">
                              <div className="divide-y divide-border">{redisRow}</div>
                            </SettingsSection>
                          )}
                          {(has("editor_font_size") || has("editor_line_numbers") || has("editor_highlight_line") || has("editor_word_wrap") || has("editor_auto_complete")) && (
                            <SettingsSection title="SQL 编辑器">
                              <div className="divide-y divide-border">
                                {has("editor_font_size") && editorFontSizeRow}
                                {has("editor_line_numbers") && editorLineNumbersRow}
                                {has("editor_highlight_line") && editorHighlightLineRow}
                                {has("editor_word_wrap") && editorWordWrapRow}
                                {has("editor_auto_complete") && editorAutoCompleteRow}
                              </div>
                            </SettingsSection>
                          )}
                          {(has("format_keyword_case") || has("format_indent_size")) && (
                            <SettingsSection title="SQL 格式化">
                              <div className="divide-y divide-border">
                                {has("format_keyword_case") && formatKeywordCaseRow}
                                {has("format_indent_size") && formatIndentSizeRow}
                              </div>
                              {formatPreviewBlock}
                            </SettingsSection>
                          )}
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
              {typographyBlock}
              {layoutBlock}
              {terminalThemeBlock}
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
