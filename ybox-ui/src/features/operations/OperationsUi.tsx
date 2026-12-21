import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { Select } from "@/components/ui/Input";
import type { SshEndpoint } from "./operations-api";

export function reportFailure(error: unknown) {
  toast.error(error instanceof Error ? error.message : String(error));
}

export function Field({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <label className={cn("flex min-w-0 flex-col gap-1.5 text-xs font-medium", className)}><span>{label}</span>{children}</label>;
}

export function ModulePanel({ icon: Icon, title, actions, children }: { icon: LucideIcon; title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-5xl p-5">
      <div className="mb-4 flex items-center justify-between gap-3">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Icon className="size-4 text-muted-foreground" />{title}</h2>
        {actions}
      </div>
      {children}
    </div>
  );
}

export function EmptyMessage({ children }: { children: ReactNode }) {
  return <p className="rounded-lg border border-dashed border-border bg-panel-subtle px-4 py-6 text-center text-xs text-muted-foreground">{children}</p>;
}

export function ServerSelector({ servers, selected, onSelect }: { servers: SshEndpoint[]; selected: string; onSelect: (id: string) => void }) {
  return (
    <Field label="SSH 连接">
      <Select value={selected} onChange={(event) => onSelect(event.target.value)} required>
        <option value="">{servers.length ? "选择服务器" : "请先在服务器页新建连接"}</option>
        {servers.map((server) => <option key={server.id} value={server.id}>{server.name} · {server.host}</option>)}
      </Select>
    </Field>
  );
}
