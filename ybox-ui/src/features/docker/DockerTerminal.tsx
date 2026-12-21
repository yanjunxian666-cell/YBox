import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { Copy, Eraser, Minus, Plus, RotateCw, Unplug } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { cn } from "@/lib/utils";
import { useWorkspace } from "@/stores/workspace";
import { terminal as terminalApi } from "@/features/operations/operations-api";
import { terminalThemeOption } from "@/features/operations/terminal-themes";
import { dockerApi } from "./docker-api";
import { errorText } from "./utils";

export function DockerTerminal({
  containerId,
  containerName,
  running,
  active,
}: {
  containerId: string;
  containerName: string;
  running: boolean;
  active: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<Terminal | null>(null);
  const refit = useRef(() => {});
  const disconnect = useRef(() => {});
  const [status, setStatus] = useState("正在启动");
  const [ended, setEnded] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(false);
  const [font, setFont] = useState(14);
  const [shellInput, setShellInput] = useState("/bin/sh");
  const [shell, setShell] = useState("/bin/sh");
  const [attempt, setAttempt] = useState(0);
  const terminalTheme = useWorkspace((state) => state.terminalTheme);
  const themeOption = terminalThemeOption(terminalTheme);
  const glass = terminalTheme === "glass";

  useEffect(() => {
    if (!running) {
      view.current = null;
      disconnect.current = () => {};
      setStatus("容器未运行");
      setEnded(false);
      setError("");
      return;
    }
    const el = host.current;
    if (!el) return;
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
    let alive = true;
    let started = false;
    let stopped = false;
    let requested = false;
    let frame = 0;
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
    const closeApi = () => {
      void terminalApi.close(id).catch(() => undefined);
    };
    term.onResize(({ cols, rows }) => {
      if (started && !stopped) void terminalApi.resize(id, cols, rows).catch(() => undefined);
    });
    term.onSelectionChange(() => setSelected(term.hasSelection()));
    term.attachCustomKeyEventHandler((event) => {
      if (event.ctrlKey && event.shiftKey && event.code === "KeyC" && term.hasSelection()) {
        if (event.type === "keydown") {
          void navigator.clipboard.writeText(term.getSelection()).catch((reason) => {
            toast.error("无法访问剪贴板", { description: errorText(reason) });
          });
        }
        return false;
      }
      return true;
    });
    const finish = (message: string, reason?: unknown) => {
      if (stopped) return;
      stopped = true;
      if (requested) closeApi();
      if (alive) {
        term.options.disableStdin = true;
        term.options.cursorBlink = false;
        setStatus(message);
        setEnded(true);
        if (reason) setError(errorText(reason));
      }
    };
    disconnect.current = () => finish("已断开");
    let pending = Promise.resolve();
    term.onData((data) => {
      if (!started || stopped) return;
      pending = pending
        .then(async () => {
          for (let position = 0; position < data.length && !stopped;) {
            let end = Math.min(data.length, position + 16384);
            if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1])) end--;
            await terminalApi.input(id, data.slice(position, end));
            position = end;
          }
        })
        .catch((reason) => finish("写入失败", reason));
    });
    const run = async () => {
      await Promise.resolve();
      if (!alive) return;
      try {
        if (el.clientWidth) fit.fit();
        const { cols, rows } = term;
        requested = true;
        await dockerApi.openTerminal(id, containerId, shell, cols, rows);
        if (stopped) {
          closeApi();
          return;
        }
        started = true;
        setStatus("运行中");
        if (term.cols !== cols || term.rows !== rows) {
          void terminalApi.resize(id, term.cols, term.rows).catch(() => undefined);
        }
        if (el.clientWidth) term.focus();
        while (!stopped) {
          const bytes = new Uint8Array(await terminalApi.read(id));
          if (stopped) break;
          if (!bytes.length) {
            finish("会话结束");
            break;
          }
          await new Promise<void>((done) => term.write(bytes, done));
        }
      } catch (reason) {
        finish(started ? "连接中断" : "启动失败", reason);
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
      disconnect.current = () => {};
    };
  }, [containerId, shell, attempt, running]);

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
  const reconnect = () => {
    setShell(shellInput.trim() || "/bin/sh");
    setAttempt((value) => value + 1);
  };
  const statusText = running ? status : "容器未运行";
  const activeSession = running && status === "运行中";

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 flex-wrap items-center gap-1 border-b border-border px-3 text-xs">
        <span className="mr-auto flex min-w-0 items-center gap-2 text-muted-foreground">
          <span
            aria-hidden
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              error && "bg-danger",
              !error && !activeSession && "bg-muted-foreground/50",
            )}
            style={activeSession ? { background: themeOption.preview.accent, boxShadow: `0 0 8px ${themeOption.preview.accent}` } : undefined}
          />
          <span className="truncate">{statusText} · {containerName}</span>
        </span>
        <Input
          aria-label="容器 Shell"
          value={shellInput}
          onChange={(event) => setShellInput(event.target.value)}
          disabled={starting(status)}
          placeholder="/bin/sh"
          title="容器内执行的 Shell 或命令，例如 /bin/sh、/bin/bash、/bin/ash"
          className="h-7 w-24 font-mono text-[11px]"
        />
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
          onClick={() => void navigator.clipboard.writeText(view.current?.getSelection() ?? "").catch((reason) => toast.error("无法访问剪贴板", { description: errorText(reason) }))}
        >
          <Copy size={14} />
        </Button>
        <Button size="icon-sm" variant="ghost" title="清空滚动历史" onClick={() => view.current?.clear()}>
          <Eraser size={14} />
        </Button>
        {activeSession ? (
          <Button size="sm" onClick={() => disconnect.current()}>
            <Unplug size={14} />
            断开
          </Button>
        ) : (
          <Button size="sm" disabled={!running || starting(status)} onClick={reconnect}>
            <RotateCw size={14} />
            重新连接
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="break-all border-b border-border p-3 text-xs text-danger">
          {error}
        </p>
      )}
      {!running ? (
        <p className="flex flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
          容器未运行，启动容器后可使用终端
        </p>
      ) : (
        <div className={cn("terminal-surface relative min-h-0 flex-1 overflow-hidden p-2", `terminal-surface-${terminalTheme}`)}>
          <div className={cn("terminal-screen-frame relative h-full w-full overflow-hidden", glass && "terminal-glass-frame")}>
            <div ref={host} className="relative z-10 h-full w-full overflow-hidden" />
          </div>
        </div>
      )}
      {starting(status) && (
        <span className="sr-only">{ended ? "会话已结束" : "正在启动"}</span>
      )}
    </div>
  );
}

function starting(status: string) {
  return status === "正在启动";
}
