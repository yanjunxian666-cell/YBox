import { useState } from "react";
import { Check, Database, Info, Monitor, Moon, ShieldCheck, Sun } from "lucide-react";
import { toast } from "sonner";
import { useWorkspace } from "../stores/workspace";
import { api, isTauri } from "../services/tauri";
import { cn } from "../lib/utils";
import { Badge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { Input, Select } from "../components/ui/Input";

export function SettingsPage() {
  const theme = useWorkspace((state) => state.theme);
  const setTheme = useWorkspace((state) => state.setTheme);
  const settings = {
    pageSize: useWorkspace((state) => state.pageSize),
    queryTimeout: useWorkspace((state) => state.queryTimeout),
    defaultReadonly: useWorkspace((state) => state.defaultReadonly),
  };
  const setSettings = useWorkspace((state) => state.setSettings);
  const [tab, setTab] = useState<"appearance" | "database" | "security" | "about">("appearance");

  const saveDatabaseSettings = async () => {
    try {
      await api.setSetting("database_preferences", settings);
      toast.success("数据库偏好已保存");
    } catch (error) {
      toast.error("保存失败", { description: error instanceof Error ? error.message : String(error) });
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-background">
      <div className="mx-auto max-w-[900px] p-6">
        <div className="mb-5"><h1 className="text-xl font-semibold tracking-tight">设置</h1><p className="mt-1 text-xs text-muted-foreground">管理 YBox 的外观、数据库行为和本地工作区。</p></div>
        <div className="grid grid-cols-[180px_1fr] gap-5">
          <nav className="space-y-1">
            {([
              ["appearance", "外观", Monitor],
              ["database", "数据库", Database],
              ["security", "安全", ShieldCheck],
              ["about", "关于", Info],
            ] as const).map(([key, label, Icon]) => <button key={key} onClick={() => setTab(key)} className={cn("flex w-full items-center gap-2 rounded-md px-3 py-2 text-xs", tab === key ? "bg-primary-soft font-medium text-primary" : "text-muted-foreground hover:bg-muted")}><Icon className="h-3.5 w-3.5" />{label}</button>)}
          </nav>
          <section className="rounded-lg border border-border bg-panel p-5">
            {tab === "appearance" && <div className="space-y-6">
              <div><h2 className="text-sm font-semibold">主题模式</h2><p className="mt-1 text-xs text-muted-foreground">选择适合当前环境的界面主题。</p><div className="mt-3 grid grid-cols-3 gap-3">{([
                ["light", "浅色", Sun], ["dark", "深色", Moon], ["system", "跟随系统", Monitor],
              ] as const).map(([value, label, Icon]) => <button key={value} onClick={() => setTheme(value)} className={cn("relative rounded-lg border p-4 text-left", theme === value ? "border-primary bg-primary-soft" : "border-border hover:bg-muted")}><Icon className={cn("mb-2 h-5 w-5", theme === value ? "text-primary" : "text-muted-foreground")} /><span className="block text-xs font-medium">{label}</span>{theme === value && <Check className="absolute right-3 top-3 h-3.5 w-3.5 text-primary" />}</button>)}</div></div>
              <div className="border-t border-border pt-5"><h2 className="text-sm font-semibold">工作区</h2><p className="mt-1 text-xs text-muted-foreground">主题、分页和超时偏好会自动保存在本机。</p><div className="mt-3 flex items-center justify-between rounded-md border border-border p-3"><div><p className="text-xs font-medium">恢复工作区</p><p className="mt-0.5 text-[11px] text-muted-foreground">应用启动时恢复上次打开的标签页。</p></div><Badge className="border-success/20 bg-success-soft text-success">已启用</Badge></div></div>
            </div>}
            {tab === "database" && <div className="space-y-5">
              <div><h2 className="text-sm font-semibold">查询与数据浏览</h2><p className="mt-1 text-xs text-muted-foreground">这些默认值用于新打开的数据表和 SQL 查询。</p></div>
              <label className="grid grid-cols-[160px_1fr] items-center gap-3"><span className="text-xs">默认每页记录数</span><Select value={settings.pageSize} onChange={(event) => setSettings({ pageSize: Number(event.target.value) })} className="max-w-[160px]">{[25, 50, 100, 200, 500, 1000].map((size) => <option key={size} value={size}>{size}</option>)}</Select></label>
              <label className="grid grid-cols-[160px_1fr] items-center gap-3"><span className="text-xs">SQL 默认超时（秒）</span><Input type="number" min={1} max={300} value={settings.queryTimeout} onChange={(event) => setSettings({ queryTimeout: Number(event.target.value) })} className="max-w-[160px]" /></label>
              <label className="grid grid-cols-[160px_1fr] items-center gap-3"><span className="text-xs">新连接默认只读</span><input type="checkbox" checked={settings.defaultReadonly} onChange={(event) => setSettings({ defaultReadonly: event.target.checked })} className="accent-[var(--primary)]" /></label>
              <div className="flex justify-end border-t border-border pt-4"><Button variant="default" onClick={saveDatabaseSettings} disabled={!isTauri()}>保存数据库偏好</Button></div>
            </div>}
            {tab === "security" && <div className="space-y-5">
              <div className="flex gap-3 rounded-lg border border-success/20 bg-success-soft p-4"><ShieldCheck className="h-5 w-5 shrink-0 text-success" /><div><h2 className="text-sm font-semibold text-success">凭据安全存储已启用</h2><p className="mt-1 text-xs leading-5 opacity-80">数据库密码通过 Windows Credential Manager / macOS Keychain 保存，不会返回给前端，也不会写入普通配置文件或日志。</p></div></div>
              <div className="space-y-3 text-xs"><div className="flex items-center justify-between border-b border-border pb-3"><span>高风险操作确认</span><Badge className="border-success/20 bg-success-soft text-success">始终启用</Badge></div><div className="flex items-center justify-between border-b border-border pb-3"><span>参数化数据操作</span><Badge className="border-success/20 bg-success-soft text-success">始终启用</Badge></div><div className="flex items-center justify-between"><span>只读连接保护</span><Badge className="border-success/20 bg-success-soft text-success">后端强制执行</Badge></div></div>
            </div>}
            {tab === "about" && <div className="space-y-5"><div className="flex items-center gap-4"><div className="flex h-14 w-14 items-center justify-center rounded-xl bg-[#20252e] text-2xl font-bold text-white">Y</div><div><h2 className="text-lg font-semibold">YBox</h2><p className="text-xs text-muted-foreground">Database Visualization & Management</p><Badge className="mt-2">版本 0.1.0</Badge></div></div><p className="border-t border-border pt-4 text-xs leading-6 text-muted-foreground">现代化专业数据库可视化管理工具。支持 MySQL、PostgreSQL 和 SQLite，提供结构浏览、ER 关系图、数据管理、SQL 工作区和数据导出。</p><div className="rounded-md bg-muted p-3 font-mono text-[10px] text-muted-foreground">Visualize Your Data. Simplify Your Work.</div></div>}
          </section>
        </div>
      </div>
    </div>
  );
}

