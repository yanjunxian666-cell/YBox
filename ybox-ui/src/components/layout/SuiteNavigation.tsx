import {
  Boxes,
  Database,
  FlaskConical,
  House,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  Settings,
  Sparkles,
  Wrench,
} from "lucide-react";
import { cn } from "../../lib/utils";
import yboxLogo from "../../assets/ybox-logo.png";

const destinations = [
  { id: "home", label: "首页", icon: House },
  { id: "database", label: "数据库", icon: Database },
  { id: "operations", label: "运维", icon: Monitor },
  { id: "testing", label: "测试", icon: FlaskConical },
  { id: "docker", label: "Docker容器管理", icon: Boxes },
  { id: "toolbox", label: "工具箱", icon: Wrench },
] as const;

export type SuiteSection = (typeof destinations)[number]["id"] | "settings";
export type NavigationPosition = "side" | "top";

export function SuiteNavigation({
  position, section, onChange, assistantOpen, onToggleAssistant, collapsed, onToggleCollapsed,
}: {
  position: NavigationPosition;
  section: SuiteSection;
  onChange: (section: SuiteSection) => void;
  assistantOpen: boolean;
  onToggleAssistant: () => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
}) {
  const horizontal = position === "top";
  const narrow = !horizontal && collapsed;
  const itemClass = cn(
    "flex h-10 shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-xs transition-colors hover:bg-muted focus-visible:outline-primary",
    horizontal ? "justify-center whitespace-nowrap" : narrow ? "w-10 justify-center" : "w-full text-left",
  );
  const activeClass = "bg-muted font-semibold text-foreground";

  return (
    <nav
      aria-label="应用导航"
      className={cn(
        "flex shrink-0 bg-panel transition-[width] duration-200 ease-out",
        horizontal
          ? "h-14 items-center gap-5 border-b border-border px-4"
          : narrow
            ? "h-full w-[60px] flex-col items-center border-r border-border px-2 py-4"
            : "h-full w-[178px] flex-col border-r border-border px-3 py-4 min-[1260px]:w-[216px] min-[1260px]:px-4",
      )}
    >
      <button
        type="button"
        className={cn("flex shrink-0 items-center gap-2.5 rounded-lg text-left", !horizontal && "mb-5", narrow && "justify-center")}
        onClick={() => onChange("home")}
        aria-label="YBox 首页"
        title={narrow ? "YBox 首页" : undefined}
      >
        <img src={yboxLogo} alt="" className="size-9 shrink-0 rounded-[10px]" draggable={false} />
        {!narrow && <span className="text-[17px] font-bold tracking-tight">YBox</span>}
      </button>

      <div className={cn("flex min-w-0 gap-1", horizontal ? "flex-1 overflow-x-auto" : "flex-1 flex-col", narrow && "items-center")}>
        {destinations.map(({ id, label, icon: Icon }) => (
          <button
            type="button"
            key={id}
            onClick={() => onChange(id)}
            aria-current={id === section ? "page" : undefined}
            aria-label={narrow ? label : undefined}
            title={narrow ? label : undefined}
            className={cn(itemClass, id === section && activeClass)}
          >
            <Icon className={cn("size-[18px] shrink-0", id !== section && "text-muted-foreground")} />
            {!narrow && label}
          </button>
        ))}
      </div>

      <div className={cn("flex gap-1", !horizontal && "w-full flex-col", narrow && "items-center")}>
        <button
          type="button"
          aria-pressed={assistantOpen}
          aria-label={narrow ? "AI 助手" : undefined}
          title={narrow ? "AI 助手" : undefined}
          onClick={onToggleAssistant}
          className={cn(itemClass, assistantOpen && activeClass)}
        >
          <Sparkles className={cn("size-[18px] shrink-0", !assistantOpen && "text-muted-foreground")} />
          {!narrow && "AI"}
        </button>
        <button
          type="button"
          aria-current={section === "settings" ? "page" : undefined}
          aria-label={narrow ? "设置" : undefined}
          title={narrow ? "设置" : undefined}
          onClick={() => onChange("settings")}
          className={cn(itemClass, section === "settings" && activeClass)}
        >
          <Settings className={cn("size-[18px] shrink-0", section !== "settings" && "text-muted-foreground")} />
          {!narrow && "设置"}
        </button>
        {!horizontal && (
          <div className={cn("mt-1 w-full border-t border-border pt-2", narrow && "flex justify-center")}>
            <button
              type="button"
              onClick={onToggleCollapsed}
              aria-expanded={!collapsed}
              aria-label={collapsed ? "展开侧边栏" : "收起侧边栏"}
              title={collapsed ? "展开侧边栏" : "收起侧边栏"}
              className={cn(itemClass, "text-muted-foreground")}
            >
              {collapsed ? <PanelLeftOpen className="size-[18px] shrink-0" /> : <PanelLeftClose className="size-[18px] shrink-0" />}
              {!narrow && "收起"}
            </button>
          </div>
        )}
      </div>
    </nav>
  );
}
