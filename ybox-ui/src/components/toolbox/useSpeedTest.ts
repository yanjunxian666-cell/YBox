import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauri } from "../../services/tauri";
import { summarizeRounds, type Round } from "./speed-analysis";
import { speedTestApi, type RouteMode, type SpeedOptions, type SpeedProgress, type SpeedTestNode, type TransferResult, type LatencyResult } from "./speed-test-api";

export type Direction = "download" | "upload";
type Stage = "latency" | Direction;
type State = "idle" | Stage | "completed" | "cancelled" | "error";
type Metrics = Partial<LatencyResult> & Partial<Record<Direction, TransferResult>>;
type Outcome = LatencyResult & Record<Direction, TransferResult> & { finishedAt: number };
interface Run { id: string; stage: Stage; dispose?: () => void }

export function useSpeedTest() {
  const [node, setNode] = useState<SpeedTestNode>("domestic");
  const [binding, setBinding] = useState<{ index: number; address: string }>();
  const [settings, setSettings] = useState({
    mode:"auto" as RouteMode, family: "auto", streams: 0, triple: false, custom: ["","",""] as [string,string,string],
  });
  const [resolved, setResolved] = useState<SpeedTestNode>();
  const [rounds, setRounds] = useState<Round[]>([]);
  const [round, setRound] = useState(1);
  const [contract, setContract] = useState({down:"",up:""});
  const ipv6 = settings.family === "auto" ? undefined : settings.family === "v6";
  const automaticNode = useRef(true);
  const proxyDetected = useRef(false);
  function observeExit(cloudflare:boolean, proxy:boolean) {
    proxyDetected.current = proxy;
    if (cloudflare && automaticNode.current && !active.current && state === "idle") setNode("overseas");
  }
  function args(selected:SpeedTestNode, requireProxy = false): [string?,SpeedOptions?] {
    const mode = requireProxy && settings.mode === "auto" ? "proxy" : settings.mode;
    if (mode !== "auto" || settings.streams || ipv6 !== undefined || selected === "custom") {
      return [binding?.address, { mode, ipv6, streams: settings.streams || undefined, custom: selected === "custom" ? settings.custom : undefined }];
    }
    return binding ? [binding.address] : [];
  }
  const profileKey = (selected: SpeedTestNode, result: Round) => JSON.stringify([
    selected, lite, binding, settings, result.path?.label, result.download.path?.label,
    result.upload.path?.label, result.download.exit?.ip ?? result.exit?.ip,
  ]);
  function configure(next:Partial<typeof settings>) {
    if (active.current || stopping) return;
    if (next.mode === "proxy") {
      setBinding(undefined);
      next = {...next, family:"auto"};
    }
    setSettings(old => ({...old,...next}));
    reset(node);
  }
  const [lite, setLite] = useState(false);
  // Only completed runs on the same route and sample plan are comparable.
  const lastResults = useRef(new Map<string, Outcome>());
  const [previous, setPrevious] = useState<Outcome>();
  const [retried, setRetried] = useState(false);
  const [measuredAt, setMeasuredAt] = useState<Partial<Record<Stage, number>>>({});
  const [finishedAt, setFinishedAt] = useState<number>();
  const [state, setState] = useState<State>("idle");
  const [metrics, setMetrics] = useState<Metrics>({});
  const [samples, setSamples] = useState<Record<Direction, TransferResult[]>>({ download: [], upload: [] });
  const [view, setView] = useState<Direction>("download");
  const [error, setError] = useState("");
  const [failedStage, setFailedStage] = useState<Stage | null>(null);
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
    setResolved(undefined);
    setRounds([]);
    setRound(1);
    setView("download");
    setPrevious(undefined);
    setFinishedAt(undefined);
    setRetried(false);
    setMeasuredAt({});
    setState("idle");
    setMetrics({});
    setSamples({ download: [], upload: [] });
    setError("");
    setFailedStage(null);
  }

  function selectNode(next: SpeedTestNode) {
    automaticNode.current = false;
    if (!active.current && !stopping && node !== next) reset(next);
  }

  function selectLite(next: boolean) {
    if (active.current || stopping || next === lite) return;
    setLite(next);
    reset(node);
  }

  function selectBinding(next?: typeof binding) {
    if (active.current || stopping) return;
    setBinding(next);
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

  const addPoint = (direction: Direction, point: TransferResult) => {
    setSamples((current) => {
      const list = current[direction];
      if (list.length && point.elapsedMs <= list[list.length - 1].elapsedMs) return current;
      return { ...current, [direction]: [...list, point] };
    });
  };

  async function start(selected = node) {
    if (active.current || stopping || !isTauri()) return;
    automaticNode.current = false;
    const run: Run = { id: crypto.randomUUID(), stage: "latency" };
    active.current = run;
    const current = () => active.current === run;
    reset(selected);
    setState("latency");
    const latency: number[] = [];
    const peaks = { download: 0, upload: 0 };
    let lastSample = 0;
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
          peaks[payload.stage] = Math.max(peaks[payload.stage], payload.mbps);
          addPoint(payload.stage, payload);
        }
      });
      if (!current()) { dispose(); return; }
      run.dispose = dispose;
      const actual = selected === "auto" ? await speedTestApi.choose(run.id, binding?.address, ipv6, settings.mode) : selected;
      if (!current()) return;
      setResolved(actual);
      let source = args(actual, actual === "overseas" && settings.mode === "auto" && proxyDetected.current);
      const results:Round[] = [];
      for (let i=0; i<(settings.triple ? 3 : 1); i++) {
        if (i) {
          run.id = crypto.randomUUID();
          run.stage = "latency";
          lastSample = 0;
          latency.length = 0;
          setMetrics({});
          setSamples({download:[], upload:[]});
          setRound(i+1);
          setState("latency");
        }
        const ping = await speedTestApi.latency(actual, run.id, ...source);
        if (!current()) return;
        if (ping.path?.viaProxy && actual === "overseas") source = args(actual, true);
        setMetrics(ping);
        setMeasuredAt({latency:Date.now()});
        const transfer = async (stage: Direction) => {
          run.stage = stage;
          setState(stage);
          const measured = await (stage === "download" ? speedTestApi.download(actual, run.id, lite, ...source) : speedTestApi.upload(actual, run.id, lite, ...source));
          if (!current()) return;
          setMetrics(previous => ({ ...previous, [stage]: measured }));
          setMeasuredAt(times=>({...times,[stage]:Date.now()}));
          // Very short transfers can finish before the first event.
          setSamples(previous => previous[stage].length ? previous : { ...previous, [stage]: [measured] });
          return measured;
        };
        const download = await transfer("download");
        if (!current() || !download) return;
        const upload = await transfer("upload");
        if (!current() || !upload) return;
        results.push({...ping, download, upload, downloadPeak: peaks.download || download.mbps, uploadPeak: peaks.upload || upload.mbps});
        peaks.download = peaks.upload = 0;
        setRounds([...results]);
      }
      const summary = summarizeRounds(results);
      setMetrics(summary);
      const profile = profileKey(actual, summary);
      const completedAt = Date.now();
      setPrevious(lastResults.current.get(profile));
      lastResults.current.set(profile, { ...summary, finishedAt: completedAt });
      setFinishedAt(completedAt);
      setState("completed");
    } catch (reason) {
      if (!current()) return;
      const label = { latency: "延迟", download: "下载", upload: "上传" }[run.stage];
      setError(label + "测试失败，请检查网络或节点状态。" + (reason instanceof Error ? reason.message : String(reason)));
      setFailedStage(run.stage);
      setState("error");
    } finally {
      if (current()) {
        active.current = null;
        run.dispose?.();
      }
    }
  }

  async function retryFailedStage() {
    if (active.current || stopping || !isTauri()) return;
    if (state !== "error" || metrics.latencyMs == null || metrics.jitterMs == null) return;
    const startStage: "download" | "upload" | null = failedStage === "download"
      ? "download"
      : failedStage === "upload" && metrics.download
        ? "upload"
        : null;
    if (!startStage) return;
    if (!measuredAt.latency || Date.now()-measuredAt.latency > 120000) {
      await start(node);
      return;
    }
    if (settings.triple) return start(node);
    const actual = resolved ?? node;
    const source = args(actual, actual === "overseas" && metrics.path?.viaProxy);
    setRetried(true);
    const ping: LatencyResult = { path:metrics.path, exit:metrics.exit, latencyMs: metrics.latencyMs, jitterMs: metrics.jitterMs, samples: metrics.samples ?? 0, p95Ms:metrics.p95Ms };
    let download = metrics.download;
    const run: Run = { id: crypto.randomUUID(), stage: startStage };
    active.current = run;
    const current = () => active.current === run;
    setError("");
    setFailedStage(null);
    setSamples((currentSamples) => startStage === "download"
      ? { ...currentSamples, download: [], upload: [] }
      : { ...currentSamples, upload: [] });
    setState(startStage);
    try {
      const dispose = await listen<SpeedProgress>("speed-test-progress", ({ payload }) => {
        if (!current() || payload.runId !== run.id || payload.stage !== run.stage || payload.stage === "latency") return;
        addPoint(payload.stage, payload);
      });
      if (!current()) { dispose(); return; }
      run.dispose = dispose;
      if (startStage === "download") {
        const measured = await speedTestApi.download(actual, run.id, lite, ...source);
        if (!current()) return;
        download = measured;
        setMetrics((currentMetrics) => ({ ...currentMetrics, download: measured }));
        setMeasuredAt(times=>({...times,download:Date.now()}));
        setSamples((currentSamples) => currentSamples.download.length ? currentSamples : { ...currentSamples, download: [measured] });
        run.stage = "upload";
        setState("upload");
      }
      if (!download) return;
      const upload = await speedTestApi.upload(actual, run.id, lite, ...source);
      if (!current()) return;
      setMetrics((currentMetrics) => ({ ...currentMetrics, upload }));
      setMeasuredAt(times=>({...times,upload:Date.now()}));
      setSamples((currentSamples) => currentSamples.upload.length ? currentSamples : { ...currentSamples, upload: [upload] });
      const summary = {...ping, download, upload};
      setRounds([summary]);
      const profile = profileKey(actual, summary);
      const completedAt = Date.now();
      setPrevious(lastResults.current.get(profile));
      lastResults.current.set(profile, { ...ping, download, upload, finishedAt: completedAt });
      setFinishedAt(completedAt);
      setState("completed");
    } catch (reason) {
      if (!current()) return;
      const label = { latency: "延迟", download: "下载", upload: "上传" }[run.stage];
      setError(label + "测试失败，请检查网络或节点状态。" + (reason instanceof Error ? reason.message : String(reason)));
      setFailedStage(run.stage);
      setState("error");
    } finally {
      if (current()) {
        active.current = null;
        run.dispose?.();
      }
    }
  }

  return { observeExit, settings, configure, round, rounds, resolved, contract, setContract, binding, selectBinding, retried, measuredAt, node, lite, selectLite, previous, finishedAt, state, running, stopping, metrics, samples, view, setView, error, failedStage, selectNode, start, stop, retryFailedStage };
}

