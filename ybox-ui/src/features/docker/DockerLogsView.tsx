import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { LoaderCircle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Input";
import { cn } from "@/lib/utils";
import { isTauri } from "@/services/tauri";
import { ContainerLogs } from "./ContainerLogs";
import { dockerApi, dockerPoll } from "./docker-api";
import { DockerQueryNotice } from "./DockerQueryNotice";
import { containerName } from "./utils";

export function DockerLogsView({ visible }: { visible: boolean }) {
  const native = isTauri();
  const [selectedId, setSelectedId] = useState("");
  const containers = useQuery({
    queryKey: ["docker", "containers"],
    queryFn: dockerApi.list,
    retry: false,
    enabled: native && visible,
    refetchInterval: dockerPoll(visible && native),
    refetchIntervalInBackground: false,
  });
  const list = containers.data ?? [];
  const selected = list.find((item) => item.id === selectedId);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 border-b border-border px-4 py-3">
        <div className="mx-auto flex w-full max-w-[1100px] flex-wrap items-center gap-2">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            容器
            <Select
              aria-label="选择日志容器"
              value={selected ? selectedId : ""}
              onChange={(event) => setSelectedId(event.target.value)}
              className="h-8 min-w-64"
            >
              <option value="">请选择容器</option>
              {list.map((container) => (
                <option key={container.id} value={container.id}>
                  {containerName(container)} · {container.status || container.state || ""}
                </option>
              ))}
            </Select>
          </label>
          <Button variant="secondary" size="sm" disabled={!native} onClick={() => void containers.refetch()}>
            <RefreshCw className={cn("size-3.5", containers.isFetching && "animate-spin")} />刷新容器
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1100px] p-4">
          {containers.isError && (
            <DockerQueryNotice error={containers.error} label="Docker 容器" onRetry={() => void containers.refetch()} />
          )}
          {!containers.data && containers.isLoading ? (
            <p role="status" className="flex items-center gap-2 rounded-xl border border-border bg-panel px-4 py-6 text-xs text-muted-foreground">
              <LoaderCircle className="size-4 animate-spin" />正在读取容器…
            </p>
          ) : !containers.data ? null : list.length === 0 ? (
            <p className="rounded-xl border border-dashed border-border bg-panel px-4 py-10 text-center text-xs text-muted-foreground">
              当前 Docker 环境没有容器
            </p>
          ) : !selected ? (
            <p className="rounded-xl border border-dashed border-border bg-panel px-4 py-10 text-center text-xs text-muted-foreground">
              选择上方容器后开始实时读取日志
            </p>
          ) : (
            <ContainerLogs containerId={selected.id} containerName={containerName(selected)} active={visible} />
          )}
        </div>
      </div>
    </div>
  );
}
