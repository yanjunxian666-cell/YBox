import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "../../services/tauri";
import { speedTestApi, type SpeedProgress, type SpeedTestNode, type TransferResult, type LatencyResult } from "./speed-test-api";

export type Direction = "download" | "upload";
type Stage = "latency" | Direction;
type State = "idle" | Stage | "completed" | "cancelled" | "error";
type Metrics = Partial<LatencyResult> & Partial<Record<Direction, TransferResult>>;
type Outcome = LatencyResult & Record<Direction, TransferResult> & { finishedAt: number };
interface Run { id: string; stage: Stage; dispose?: () => void }

export function useSpeedTest() {
  const [node, setNode] = useState<SpeedTestNode>("domestic");
  const [lite, setLite] = useState(false);
  // Only completed runs on the same route and sample plan are comparable.
  const lastResults = useRef(new Map<string, Outcome>());
  const [previous, setPrevious] = useState<Outcome>();
  const [state, setState] = useState<State>("idle");
  const [metrics, setMetrics] = useState<Metrics>({});
  const [samples, setSamples] = useState<Record<Direction, TransferResult[]>>({ download: [], upload: [] });
  const [view, setView] = useState<Direction>("download");
  const [error, setError] = useState("");
  const [stopping, setStopping] = useState(false);
  const active = useRef<Run | null>(null);
  const running = state === "latency" || state === "download" || state === "upload";

  useEffect(() => () => {
    const run = active.current;
    active.current = null;
    run?.dispose?.();
    if (run) void speedTestApi.cancel(run.id).catch(() => undefined);
  }, []);

  function reset(selected: SpeedTestNode) {
    setNode(selected);
    setView("download");
    setPrevious(undefined);
    setState("idle");
    setMetrics({});
    setSamples({ download: [], upload: [] });
    setError("");
  }

  function selectNode(next: SpeedTestNode) {
    if (!active.current && !stopping && node !== next) reset(next);
  }

  function selectLite(next: boolean) {
    if (active.current || stopping || next === lite) return;
    setLite(next);
    reset(node);
  }

  async function stop() {
    const run = active.current;
    if (!run) return;
    active.current = null;
    run.dispose?.();
    setStopping(true);
    try {
      await speedTestApi.cancel(run.id);
      setState("cancelled");
    } catch (reason) {
      setState("error");
      setError("无法确认测速请求已停止，请检查桌面连接。" + String(reason));
    } finally {
      setStopping(false);
    }
  }

  async function start(selected = node) {
    if (active.current || stopping || !isTauri()) return;
    const run: Run = { id: crypto.randomUUID(), stage: "latency" };
    active.current = run;
    const current = () => active.current === run;
    reset(selected);
    setState("latency");
    const latency: number[] = [];
    let lastSample = 0;
    const addPoint = (direction: Direction, point: TransferResult) => {
      setSamples(previous => {
        const list = previous[direction];
        if (list.length && point.elapsedMs <= list[list.length - 1].elapsedMs) return previous;
        return { ...previous, [direction]: [...list, point] };
      });
    };
    try {
      const dispose = await listen<SpeedProgress>("speed-test-progress", ({ payload }) => {
        if (!current() || payload.runId !== run.id || payload.stage !== run.stage) return;
        if (payload.stage === "latency") {
          if (payload.samples <= lastSample) return;
          lastSample = payload.samples;
          latency.push(payload.latencyMs);
          const delta = latency.slice(1).reduce((sum, ms, i) => sum + Math.abs(ms - latency[i]), 0);
          setMetrics({ latencyMs: payload.latencyMs, samples: payload.samples,
            jitterMs: latency.length > 1 ? delta / (latency.length - 1) : undefined });
        } else {
          addPoint(payload.stage, payload);
        }
      });
      if (!current()) { dispose(); return; }
      run.dispose = dispose;
      const ping = await speedTestApi.latency(selected, run.id);
      if (!current()) return;
      setMetrics(ping);
      const transfer = async (stage: Direction) => {
        run.stage = stage;
        setState(stage);
        const measured = await (stage === "download" ? speedTestApi.download(selected, run.id, lite) : speedTestApi.upload(selected, run.id, lite));
        if (!current()) return;
        setMetrics(previous => ({ ...previous, [stage]: measured }));
        // Very short transfers can finish before the first event.
        setSamples(previous => previous[stage].length ? previous : { ...previous, [stage]: [measured] });
        return measured;
      };
      const download = await transfer("download");
      if (!current() || !download) return;
      const upload = await transfer("upload");
      if (!current() || !upload) return;
      const profile = selected + (lite ? "-lite" : "-standard");
      setPrevious(lastResults.current.get(profile));
      lastResults.current.set(profile, { ...ping, download, upload, finishedAt: Date.now() });
      setState("completed");
    } catch (reason) {
      if (!current()) return;
      const label = { latency: "延迟", download: "下载", upload: "上传" }[run.stage];
      setError(label + "测试失败，请检查网络或节点状态。" + (reason instanceof Error ? reason.message : String(reason)));
      setState("error");
    } finally {
      if (current()) {
        active.current = null;
        run.dispose?.();
      }
    }
  }

  return { node, lite, selectLite, previous, state, running, stopping, metrics, samples, view, setView, error, selectNode, start, stop };
}

