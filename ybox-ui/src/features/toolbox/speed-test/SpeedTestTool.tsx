import { useEffect, useRef, useState } from "react";
import { DiagnosticsPanel } from "@/features/toolbox/network-check/NetworkLive";
import { isTauri } from "@/services/tauri";
import { NetworkCheckPanel } from "@/features/toolbox/network-check/NetworkCheckPanel";
import { SpeedExitPanel } from "./SpeedExitPanel";
import { SpeedHistoryPanel } from "./SpeedHistoryPanel";
import { SpeedTestPanel } from "./SpeedTestPanel";
import { useSpeedTest } from "./useSpeedTest";
import type { SpeedTestNode } from "./speed-test-api";
import {
  addSpeedReport,
  loadSpeedReports,
  saveSpeedReports,
  type SpeedTestReport,
} from "./speed-test-history";

export interface SpeedTestCommand {
  id: number;
  action: "start" | "cancel" | "select";
  node?: SpeedTestNode;
}

export function SpeedTestTool({ command }: { command?: SpeedTestCommand } = {}) {
  const native = isTauri();
  const test = useSpeedTest();
  const { settings, rounds, resolved, retried, measuredAt, node, lite, finishedAt, state, running, metrics, samples, start, stop, selectNode } = test;
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [reports, setReports] = useState<SpeedTestReport[]>(() => loadSpeedReports());
  const recordedAtRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (state !== "completed" || finishedAt == null || !metrics.download || !metrics.upload || metrics.latencyMs == null || metrics.jitterMs == null) return;
    if (recordedAtRef.current === finishedAt) return;
    recordedAtRef.current = finishedAt;
    const paths = new Set(rounds.flatMap(r => [r.path, r.download.path, r.upload.path]).flatMap(p => p ? [p.viaProxy] : []));
    const report: SpeedTestReport = {
      transport: paths.size > 1 ? "mixed" : paths.has(true) ? "proxy" : paths.has(false) ? "system" : undefined,
      id: crypto.randomUUID(),
      finishedAt,
      node: resolved ?? node,
      rounds: rounds.length, family: settings.family, streams: settings.streams,
      downloadLoaded: metrics.download.loaded?.latencyMs, uploadLoaded: metrics.upload.loaded?.latencyMs,
      lite,
      downloadPeak: samples.download.length ? Math.max(...samples.download.map(p => p.mbps), ...rounds.map(r=>r.downloadPeak ?? 0)) : undefined,
      uploadPeak: samples.upload.length ? Math.max(...samples.upload.map(p => p.mbps), ...rounds.map(r=>r.uploadPeak ?? 0)) : undefined,
      retried, measuredAt, p95Ms:metrics.p95Ms,downloadBytes:rounds.reduce((s,r)=>s+r.download.bytes,0),uploadBytes:rounds.reduce((s,r)=>s+r.upload.bytes,0),
      downloadMbps: metrics.download.mbps,
      uploadMbps: metrics.upload.mbps,
      latencyMs: metrics.latencyMs,
      jitterMs: metrics.jitterMs,
    };
    setReports((current) => {
      const next = addSpeedReport(current, report);
      saveSpeedReports(next);
      return next;
    });
  }, [state, finishedAt, metrics, node, lite, retried, measuredAt, samples, rounds, resolved, settings]);

  const commandRef = useRef(command);
  commandRef.current = command;
  const commandId = command?.id;
  const speedActionsRef = useRef({ start, stop, selectNode });
  speedActionsRef.current = { start, stop, selectNode };

  useEffect(() => {
    const next = commandRef.current;
    if (!next) return;
    if (next.action === "cancel") {
      void speedActionsRef.current.stop();
      return;
    }
    if (next.action === "select") {
      if (next.node) speedActionsRef.current.selectNode(next.node);
      return;
    }
    void speedActionsRef.current.start(next.node);
  }, [commandId]);

  function removeReport(id: string) {
    setReports((current) => {
      const next = current.filter((item) => item.id !== id);
      saveSpeedReports(next);
      return next;
    });
  }

  function clearReports() {
    setReports([]);
    saveSpeedReports([]);
  }

  function toggleSection(id: string) {
    setCollapsed((current) => ({ ...current, [id]: !current[id] }));
  }

  function startWebSpeedTest() {
    setCollapsed(current => ({...current, speed: false}));
    document.getElementById("speed-test-panel")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    if (!running && native) void start();
  }

  return (
    <div className="@container min-h-0 flex-1 scroll-pt-20 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-4 px-4 py-4 @min-[800px]:px-6">
        <nav aria-label="页面分区" className="sticky top-0 z-10 -mx-1 flex rounded-xl bg-panel/95 p-1 shadow-xs backdrop-blur-sm flex-wrap items-center gap-1.5 text-[11px]">
          {[
            { id: "current-exit", section: "exit", label: "出口", full: "跳到当前出口" },
            { id: "speed-test-panel", section: "speed", label: "测速", full: "跳到网页测速" },
            { id: "speed-test-history", section: "history", label: "历史", full: "跳到测速历史" },
            { id: "network-quality", label: "诊断", full: "跳到网络质量" },
            { id: "network-check", section: "check", label: "检测", full: "跳到网络检测" },
            { id: "network-check-history", section: "checkHistory", label: "检测历史", full: "跳到检测历史" },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              aria-label={item.full}
              onClick={() => {
                const section = item.section;
                if (section) setCollapsed(current => ({ ...current, [section]: false }));
                document.getElementById(item.id)?.scrollIntoView?.({ behavior: "smooth", block: "start" });
              }}
              className="rounded-md border border-border bg-panel px-2 py-1 text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground"
            >
              {item.label}
            </button>
          ))}
          <span className="ml-auto text-muted-foreground">本机网络工具</span>
        </nav>
        <SpeedExitPanel
          test={test}
          native={native}
          collapsed={Boolean(collapsed.exit)}
          onToggleCollapse={() => toggleSection("exit")}
          onStartCurrentExit={() => {
            setCollapsed(prev => ({ ...prev, speed: false }));
            void start("overseas");
            document.getElementById("speed-test-panel")?.scrollIntoView?.({ behavior: "smooth", block: "start" });
          }}
        />
        <SpeedTestPanel
          test={test}
          native={native}
          collapsed={Boolean(collapsed.speed)}
          onToggleCollapse={() => toggleSection("speed")}
        />
        <SpeedHistoryPanel
          reports={reports}
          onRemove={removeReport}
          onClear={clearReports}
          collapsed={Boolean(collapsed.history)}
          onToggleCollapse={() => toggleSection("history")}
        />
        <DiagnosticsPanel />
        <NetworkCheckPanel
          native={native}
          collapsed={collapsed}
          onToggleSection={toggleSection}
          onStartSpeedTest={startWebSpeedTest}
        />
      </div>
    </div>
  );
}
