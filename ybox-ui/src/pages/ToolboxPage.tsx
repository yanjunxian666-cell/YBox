import { useEffect, useRef, useState, type ReactNode } from "react";
import { Gauge, MapPin, Network, QrCode, Wrench } from "lucide-react";
import { cn } from "../lib/utils";
import { AddressGeneratorTool } from "@/features/toolbox/address/AddressGeneratorTool";
import { PortTool } from "@/features/toolbox/ports/PortTool";
import { QrCodeTool, type QrConfig } from "@/features/toolbox/qrcode/QrCodeTool";
import { SpeedTestTool, type SpeedTestCommand } from "@/features/toolbox/speed-test/SpeedTestTool";

const tools = [
  { id: "qrcode", label: "二维码", icon: QrCode },
  { id: "speed", label: "网络测速", icon: Gauge },
  { id: "ports", label: "清除端口", icon: Network },
  { id: "address", label: "地址生成器", icon: MapPin },
] as const;

export type ToolId = (typeof tools)[number]["id"];

export function ToolboxPage({ tool, onToolChange, qrConfig, onQrConfigChange, speedCommand }: {
  tool?: ToolId;
  onToolChange?: (tool: ToolId) => void;
  qrConfig?: QrConfig;
  onQrConfigChange?: (patch: Partial<QrConfig>) => void;
  speedCommand?: SpeedTestCommand;
} = {}) {
  const [local, setLocal] = useState<ToolId>("qrcode");
  const active = tool ?? local;
  // Switching tools remounts SpeedTestTool. Do not replay an old Agent command.
  const handledSpeedCommand = useRef<number | undefined>(undefined);
  const pending = speedCommand?.id === handledSpeedCommand.current ? undefined : speedCommand;
  useEffect(() => {
    if (active === "speed" && speedCommand) handledSpeedCommand.current = speedCommand.id;
  }, [active, speedCommand]);
  const [visited, setVisited] = useState<ReadonlySet<ToolId>>(() => new Set([active]));
  useEffect(() => {
    setVisited((current) => current.has(active) ? current : new Set([...current, active]));
  }, [active]);
  const setActive = (next: ToolId) => {
    if (onToolChange) onToolChange(next);
    else setLocal(next);
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <header className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-panel px-4 py-2.5">
        <h1 className="flex items-center gap-2 text-sm font-semibold">
          <Wrench className="size-4 text-muted-foreground" />工具箱
        </h1>
        <nav aria-label="工具选择" className="flex items-center gap-0.5 rounded-lg bg-muted p-0.5">
          {tools.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-current={active === id ? "page" : undefined}
              onClick={() => setActive(id)}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs transition-colors",
                active === id ? "bg-panel font-semibold text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="size-3.5" />{label}
            </button>
          ))}
        </nav>
      </header>
      {visited.has("qrcode") && (
        <ToolPane active={active === "qrcode"}>
          <QrCodeTool config={qrConfig} onConfigChange={onQrConfigChange} />
        </ToolPane>
      )}
      {active === "speed" && (
        <ToolPane active>
          <SpeedTestTool command={pending} />
        </ToolPane>
      )}
      {visited.has("ports") && (
        <ToolPane active={active === "ports"}>
          <PortTool />
        </ToolPane>
      )}
      {visited.has("address") && (
        <ToolPane active={active === "address"}>
          <AddressGeneratorTool />
        </ToolPane>
      )}
    </div>
  );
}

function ToolPane({ active, children }: { active: boolean; children: ReactNode }) {
  return <div className={cn("min-h-0 flex-1", !active && "hidden")} hidden={active ? undefined : true}>{children}</div>;
}
