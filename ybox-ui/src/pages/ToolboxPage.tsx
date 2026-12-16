import { useState } from "react";
import { Gauge, QrCode, Wrench } from "lucide-react";
import { cn } from "../lib/utils";
import { QrCodeTool } from "../components/toolbox/QrCodeTool";
import { SpeedTestTool } from "../components/toolbox/SpeedTestTool";

const tools = [
  { id: "qrcode", label: "二维码", icon: QrCode },
  { id: "speed", label: "Wi-Fi 测速", icon: Gauge },
] as const;

type ToolId = (typeof tools)[number]["id"];

export function ToolboxPage() {
  const [active, setActive] = useState<ToolId>("qrcode");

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
      {active === "qrcode" ? <QrCodeTool /> : <SpeedTestTool />}
    </div>
  );
}
