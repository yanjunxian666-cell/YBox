import { useMemo, useState } from "react";
import { Activity, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { cn } from "@/lib/utils";
import { useDockerEventFeed } from "./useDockerEvents";

const kindLabels: Record<string, string> = {
  container: "容器",
  image: "镜像",
  network: "网络",
  volume: "卷",
  builder: "构建",
};

const actionTones: Record<string, string> = {
  start: "bg-success-soft text-success",
  die: "bg-danger-soft text-danger",
  kill: "bg-danger-soft text-danger",
  destroy: "bg-danger-soft text-danger",
  remove: "bg-danger-soft text-danger",
  create: "bg-primary-soft text-primary",
  connect: "bg-primary-soft text-primary",
  disconnect: "bg-muted text-muted-foreground",
};

function formatEventTime(value?: number) {
  if (!value) return "—";
  const date = new Date(value * 1000);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleTimeString("zh-CN", { hour12: false });
}

export function DockerEventsView({ visible }: { visible: boolean }) {
  const [keyword, setKeyword] = useState("");
  const [kind, setKind] = useState("all");
  const { events, clearEvents } = useDockerEventFeed();

  const filtered = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return events.filter((event) => {
      if (kind !== "all" && event.type !== kind) return false;
      if (!query) return true;
      return [event.name, event.action, event.id, event.image, event.project]
        .some((value) => (value ?? "").toLowerCase().includes(query));
    });
  }, [events, keyword, kind]);

  const kinds = useMemo(() => {
    const available = new Set(events.map((event) => event.type).filter(Boolean) as string[]);
    return ["all", ...Array.from(available).sort()];
  }, [events]);

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1180px] flex-col gap-4 p-4">
        <div className="grid grid-cols-2 gap-3 min-[760px]:grid-cols-4">
          {[
            { label: "事件总数", value: events.length },
            { label: "容器事件", value: events.filter((event) => event.type === "container").length },
            { label: "镜像事件", value: events.filter((event) => event.type === "image").length },
            { label: "网络与卷", value: events.filter((event) => event.type === "network" || event.type === "volume").length },
          ].map((item) => (
            <div key={item.label} className="rounded-xl border border-border bg-panel px-4 py-3">
              <p className="text-[11px] text-muted-foreground">{item.label}</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{item.value}</p>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-56 flex-1">
            <Input
              value={keyword}
              onChange={(event) => setKeyword(event.target.value)}
              aria-label="搜索事件"
              placeholder="按名称、动作、镜像或项目搜索"
              className="h-9"
            />
          </div>
          <div role="group" aria-label="事件类型筛选" className="flex rounded-lg bg-muted p-0.5">
            {kinds.map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={kind === item}
                onClick={() => setKind(item)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-3 py-1.5 text-xs transition-colors",
                  kind === item ? "bg-panel font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {item === "all" ? "全部" : kindLabels[item] ?? item}
              </button>
            ))}
          </div>
          <Button variant="secondary" size="sm" disabled={!events.length} onClick={clearEvents}>
            <Trash2 className="size-3.5" />清空
          </Button>
        </div>

        {!visible ? null : events.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border bg-panel px-4 py-10 text-center text-xs text-muted-foreground">
            暂无事件。Docker 页面保持打开时，容器、镜像、网络与卷的变化会实时出现在这里。
          </p>
        ) : filtered.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border bg-panel px-4 py-10 text-center text-xs text-muted-foreground">
            没有匹配的事件，请调整搜索或筛选条件
          </p>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border bg-panel">
            <table className="w-full min-w-[720px] text-left text-xs">
              <thead className="bg-panel-subtle text-muted-foreground">
                <tr>
                  {["时间", "类型", "动作", "对象", "镜像", "项目"].map((title) => (
                    <th key={title} className="px-3 py-2.5 font-medium">{title}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((event, index) => (
                  <tr key={`${event.id ?? ""}-${event.time ?? 0}-${index}`} className="border-t border-border align-top">
                    <td className="px-3 py-2 whitespace-nowrap tabular-nums text-muted-foreground">{formatEventTime(event.time)}</td>
                    <td className="px-3 py-2">{kindLabels[event.type ?? ""] ?? event.type ?? "—"}</td>
                    <td className="px-3 py-2">
                      <span className={cn("inline-flex rounded px-1.5 py-0.5 text-[10px] font-medium", actionTones[event.action ?? ""] ?? "bg-muted text-muted-foreground")}>
                        {event.action ?? "—"}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-medium break-all">{event.name || "—"}</td>
                    <td className="px-3 py-2 font-mono text-[11px] break-all">{event.image || "—"}</td>
                    <td className="px-3 py-2 font-mono text-[11px] break-all text-muted-foreground">{event.project || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <p className="flex items-center gap-1.5 text-[11px] leading-5 text-muted-foreground">
          <Activity className="size-3.5" />
          事件来自 Docker Engine 的实时事件流，保留最近 200 条；页面隐藏或关闭后订阅会停止。
        </p>
      </div>
    </div>
  );
}
