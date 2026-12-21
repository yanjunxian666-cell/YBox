import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { Copy, Eraser, FolderOpen, Minus, Plus, RotateCw, Unplug } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/utils";
import { useWorkspace } from "@/stores/workspace";
import { reportFailure } from "./OperationsUi";
import { terminal, type RemoteMode } from "./operations-api";
import type { Profile } from "./profiles";
import { terminalThemeOption } from "./terminal-themes";

export type SessionTab = { id: string; endpoint: Profile; mode: RemoteMode; record: boolean };
export default function EmbeddedTerminal({
  tab,
  active,
  onRestart,
}: {
  tab: SessionTab;
  active: boolean;
  onRestart: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<Terminal | null>(null);
  const [status, setStatus] = useState("正在启动");
  const [font, setFont] = useState(14);
  const [selected, setSelected] = useState(false);
  const [ended, setEnded] = useState(false);
  const [error, setError] = useState("");
  const terminalTheme = useWorkspace((state) => state.terminalTheme);
  const themeOption = terminalThemeOption(terminalTheme);
  const glass = terminalTheme === "glass";
  const refit = useRef(() => {});
  const disconnect = useRef(() => {});
  useEffect(() => {
    const el = host.current!;
    setStatus("正在启动");
    setEnded(false);
    setError("");
    setSelected(false);
    const initialTheme = terminalThemeOption(useWorkspace.getState().terminalTheme);
    const term = new Terminal({
      fontFamily: getComputedStyle(el).getPropertyValue("--code-family").trim() || "Consolas, monospace",
      fontSize: 14,
      lineHeight: 1.16,
      cursorBlink: true,
      cursorStyle: initialTheme.cursorStyle,
      fontWeight: initialTheme.fontWeight,
      fontWeightBold: initialTheme.fontWeightBold,
      letterSpacing: initialTheme.letterSpacing,
      scrollback: 6000,
      allowTransparency: true,
      theme: initialTheme.xterm,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    view.current = term;
    let alive = true,
      requested = false,
      started = false,
      stopped = false,
      frame = 0;
    const id = crypto.randomUUID();
    const resize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (alive && el.clientWidth > 20 && el.clientHeight > 20) fit.fit();
      });
    };
    refit.current = resize;
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    term.onResize(({ cols, rows }) => {
      if (started && !stopped)
        void terminal.resize(id, cols, rows).catch((e) => {
          if (!stopped) reportFailure(e);
        });
    });
    term.onSelectionChange(() => setSelected(term.hasSelection()));
    term.attachCustomKeyEventHandler((e) => {
      if (e.ctrlKey && e.shiftKey && e.code === "KeyC" && term.hasSelection()) {
        if (e.type === "keydown") void navigator.clipboard.writeText(term.getSelection()).catch(reportFailure);
        return false;
      }
      return true;
    });
    const close = () => terminal.close(id).catch(reportFailure);
    const finish = (message: string, reason?: unknown) => {
      if (stopped) return;
      stopped = true;
      if (requested) void close();
      if (alive) {
        term.options.disableStdin = true;
        term.options.cursorBlink = false;
        setStatus(message);
        setEnded(true);
        if (reason) setError(reason instanceof Error ? reason.message : String(reason));
      }
    };
    disconnect.current = () => finish("已断开");
    // Serialize writes so pasted commands and individual keys cannot overtake each other.
    let pending = Promise.resolve();
    term.onData((data) => {
      if (!started || stopped) return;
      pending = pending
        .then(async () => {
          for (let pos = 0; pos < data.length && !stopped;) {
            let end = Math.min(data.length, pos + 16384);
            if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
            await terminal.input(id, data.slice(pos, end));
            pos = end;
          }
        })
        .catch((e) => finish("写入失败", e));
    });
    const run = async () => {
      // Let StrictMode finish its setup/cleanup pass before spawning a process.
      await Promise.resolve();
      if (!alive) return;
      try {
        if (el.clientWidth) fit.fit();
        const { cols, rows } = term;
        requested = true;
        await terminal.open(id, tab.endpoint, tab.mode, cols, rows, tab.record);
        if (stopped) {
          await close();
          return;
        }
        started = true;
        setStatus("运行中");
        if (term.cols !== cols || term.rows !== rows)
          void terminal.resize(id, term.cols, term.rows).catch((e) => {
            if (!stopped) reportFailure(e);
          });
        if (el.clientWidth) term.focus();
        while (!stopped) {
          const bytes = new Uint8Array(await terminal.read(id));
          if (stopped) break;
          if (!bytes.length) {
            finish("会话结束");
            break;
          }
          await new Promise<void>((done) => term.write(bytes, done));
        }
      } catch (e) {
        finish(started ? "连接中断" : "启动失败", e);
      }
    };
    void run();
    return () => {
      alive = false;
      finish("已关闭");
      observer.disconnect();
      cancelAnimationFrame(frame);
      term.dispose();
      view.current = null;
    };
  }, [tab]);
  useEffect(() => {
    if (!view.current) return;
    const next = terminalThemeOption(terminalTheme);
    view.current.options.theme = next.xterm;
    view.current.options.cursorStyle = next.cursorStyle;
    view.current.options.fontWeight = next.fontWeight;
    view.current.options.fontWeightBold = next.fontWeightBold;
    view.current.options.letterSpacing = next.letterSpacing;
  }, [terminalTheme]);
  useEffect(() => {
    if (active && view.current) {
      refit.current();
      view.current.focus();
    }
  }, [active]);
  const zoom = (amount: number) => {
    const next = Math.min(24, Math.max(10, font + amount));
    if (view.current) view.current.options.fontSize = next;
    setFont(next);
    refit.current();
  };
  const running = status === "运行中";
  const failed = Boolean(error);
  return (
    <div className={active ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
      <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-3 text-xs">
        <span className="mr-auto flex min-w-0 items-center gap-2 text-muted-foreground">
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              failed && "bg-danger",
              !failed && !running && "bg-muted-foreground/50",
            )}
            style={running ? { background: themeOption.preview.accent, boxShadow: `0 0 8px ${themeOption.preview.accent}` } : undefined}
          />
          <span className="truncate">
            {status} · {tab.endpoint.host}
            {tab.record && !ended ? " · 输出录制中" : ""}
          </span>
        </span>
        <Button size="icon-sm" variant="ghost" title="缩小字号" onClick={() => zoom(-1)}>
          <Minus size={14} />
        </Button>
        <span>{font}</span>
        <Button size="icon-sm" variant="ghost" title="放大字号" onClick={() => zoom(1)}>
          <Plus size={14} />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          disabled={!selected}
          title="复制选区 (Ctrl+Shift+C)"
          onClick={() =>
            void navigator.clipboard.writeText(view.current?.getSelection() ?? "").catch(reportFailure)
          }
        >
          <Copy size={14} />
        </Button>
        <Button size="icon-sm" variant="ghost" title="清空滚动历史" onClick={() => view.current?.clear()}>
          <Eraser size={14} />
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          title="打开日志目录"
          onClick={() => void terminal.logs().catch(reportFailure)}
        >
          <FolderOpen size={14} />
        </Button>
        {ended ? (
          <Button size="sm" onClick={onRestart}>
            <RotateCw size={14} />
            重新连接
          </Button>
        ) : (
          <Button size="sm" onClick={() => disconnect.current()}>
            <Unplug size={14} />
            断开
          </Button>
        )}
      </div>
      {tab.endpoint.protocol === "tunnel" && (
        <div className="max-h-28 shrink-0 overflow-auto border-b border-border px-4 py-2 text-xs">
          <p className="mb-1 text-muted-foreground">转发配置 · SSH 进程运行期间请保持会话开启</p>
          {tab.endpoint.forwards.map((rule, i) => (
            <div key={i} className="flex items-center gap-3 py-0.5">
              <span>{{ local: "本地", remote: "远程", dynamic: "动态" }[rule.kind]}</span>
              <code>
                {rule.bind}:{rule.port} → {rule.kind === "dynamic" ? "SOCKS" : rule.target + ":" + rule.targetPort}
              </code>
              <span className="truncate text-muted-foreground">{rule.name}</span>
            </div>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="break-all p-3 text-xs text-danger">
          {error}
        </p>
      )}
      <div className={cn("terminal-surface relative min-h-0 flex-1 overflow-hidden p-2", `terminal-surface-${terminalTheme}`)}>
        <div className={cn("terminal-screen-frame relative h-full w-full overflow-hidden", glass && "terminal-glass-frame")}>
          <div ref={host} className="relative z-10 h-full w-full overflow-hidden" />
        </div>
      </div>
    </div>
  );
}
