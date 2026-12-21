import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { dockerApi } from "./docker-api";
import { errorText } from "./utils";

export function isDockerConnecting(error: unknown) {
  return errorText(error).includes("正在连接虚拟 Docker 环境");
}

export function DockerQueryNotice({
  error,
  label,
  hint,
  onRetry,
}: {
  error: unknown;
  label: string;
  hint?: string;
  onRetry?: () => void;
}) {
  const message = errorText(error);
  const connecting = isDockerConnecting(error);
  return (
    <div
      role={connecting ? "status" : "alert"}
      className={connecting
        ? "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-panel px-4 py-3 text-xs text-muted-foreground"
        : "flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger/25 bg-danger-soft px-4 py-3 text-xs text-danger"}
    >
      <div className="flex min-w-0 items-start gap-2">
        {connecting && <LoaderCircle className="mt-0.5 size-3.5 shrink-0 animate-spin" />}
        <div className="min-w-0">
          <p className="break-words">{connecting ? message : `无法读取 ${label}：${message}`}</p>
          {!connecting && hint && <p className="mt-1 text-muted-foreground">{hint}</p>}
        </div>
      </div>
      {onRetry && (
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            void dockerApi.retryConnection().catch(() => undefined).then(() => onRetry());
          }}
        >
          重试
        </Button>
      )}
    </div>
  );
}
