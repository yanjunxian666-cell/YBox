import { errorMessage } from "@/lib/utils";
import { useEffect, useState } from "react";
import { Download, Minus, Plus, QrCode, RefreshCw } from "lucide-react";
import QRCode from "qrcode";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Select, Textarea } from "@/components/ui/Input";

export type QrErrorLevel = "L" | "M" | "Q" | "H";
export type QrFormat = "png" | "svg";
export interface QrConfig {
  content: string;
  size: number;
  level: QrErrorLevel;
  format: QrFormat;
  border: number;
}

const sizes = [200, 300, 400, 500];
const levels: { value: QrErrorLevel; label: string }[] = [
  { value: "L", label: "L (7%)" },
  { value: "M", label: "M (15%)" },
  { value: "Q", label: "Q (25%)" },
  { value: "H", label: "H (30%)" },
];
const defaultConfig: QrConfig = { content: "", size: 400, level: "M", format: "png", border: 2 };

export function QrCodeTool({ config, onConfigChange }: {
  config?: QrConfig;
  onConfigChange?: (patch: Partial<QrConfig>) => void;
} = {}) {
  const [local, setLocal] = useState<QrConfig>(defaultConfig);
  const current = config ?? local;
  const { content, size, level, format, border } = current;
  const update = (patch: Partial<QrConfig>) => {
    if (onConfigChange) onConfigChange(patch);
    else setLocal((value) => ({ ...value, ...patch }));
  };
  const setContent = (value: string) => update({ content: value });
  const setSize = (value: number) => update({ size: value });
  const setLevel = (value: QrErrorLevel) => update({ level: value });
  const setFormat = (value: QrFormat) => update({ format: value });
  const setBorder = (value: number) => update({ border: value });
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const text = content;
    if (!text.trim()) {
      setPreview(null);
      setError("");
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const render = format === "png"
        ? QRCode.toDataURL(text, {
            width: size,
            margin: border,
            errorCorrectionLevel: level,
            color: { dark: "#111111", light: "#ffffff" },
          })
        : QRCode.toString(text, {
            type: "svg",
            width: size,
            margin: border,
            errorCorrectionLevel: level,
          }).then((svg) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
      void render.then(
        (url) => {
          if (cancelled) return;
          setPreview(url);
          setError("");
        },
        (reason) => {
          if (cancelled) return;
          setPreview(null);
          const message = errorMessage(reason);
          setError(/too (?:big|long)|amount of data|overflow/i.test(message)
            ? "内容过长，无法生成二维码；请缩短内容或降低纠错级别"
            : message);
        },
      );
    }, 160);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [border, content, format, level, refreshKey, size]);

  function download() {
    if (!preview) return;
    const anchor = document.createElement("a");
    anchor.href = preview;
    anchor.download = `qrcode.${format}`;
    anchor.click();
    toast.success("二维码已下载");
  }

  const adjustBorder = (delta: number) => setBorder(Math.max(0, Math.min(10, border + delta)));

  return (
    <div className="@container min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[1040px] flex-col gap-4 px-4 py-4 @min-[800px]:px-6">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-2xl border border-border bg-panel px-4 py-3">
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            尺寸
            <Select aria-label="二维码尺寸" value={size} onChange={(event) => setSize(Number(event.target.value))}>
              {sizes.map((value) => <option key={value} value={value}>{value} px</option>)}
            </Select>
          </label>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            纠错
            <Select aria-label="纠错级别" value={level} onChange={(event) => setLevel(event.target.value as QrErrorLevel)}>
              {levels.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </Select>
          </label>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            格式
            <Select aria-label="导出格式" value={format} onChange={(event) => setFormat(event.target.value === "svg" ? "svg" : "png")}>
              <option value="png">PNG</option>
              <option value="svg">SVG</option>
            </Select>
          </label>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            边框
            <div className="flex items-center gap-1">
              <Button variant="secondary" size="icon-sm" aria-label="减小边框" disabled={border <= 0} onClick={() => adjustBorder(-1)}>
                <Minus className="size-3" />
              </Button>
              <span className="w-6 text-center text-xs tabular-nums text-foreground" aria-label="边框大小">{border}</span>
              <Button variant="secondary" size="icon-sm" aria-label="增大边框" disabled={border >= 10} onClick={() => adjustBorder(1)}>
                <Plus className="size-3" />
              </Button>
            </div>
          </div>
        </div>

        {error && <p role="alert" className="rounded-xl border border-danger/20 bg-danger-soft px-4 py-2 text-xs text-danger">{error}</p>}

        <div className="grid gap-4 @min-[760px]:grid-cols-[minmax(0,1fr)_320px]">
          <section className="flex min-h-[340px] flex-col gap-3 rounded-2xl border border-border bg-panel p-4">
            <h2 className="text-[13px] font-semibold">文本内容</h2>
            <Textarea
              value={content}
              onChange={(event) => setContent(event.target.value)}
              placeholder="输入要写入二维码的文字或网址，输入后右侧实时预览"
              aria-label="二维码文本内容"
              className="min-h-[220px] flex-1 resize-none"
              maxLength={4_000}
              spellCheck={false}
            />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-[11px] leading-5 text-muted-foreground">仅在本机生成二维码，不会上传内容；内容越长，二维码越密集。</p>
              <Button variant="secondary" size="sm" onClick={() => setRefreshKey((key) => key + 1)}>
                <RefreshCw className="size-3.5" />刷新预览
              </Button>
            </div>
          </section>

          <section className="flex min-h-[340px] flex-col gap-3 rounded-2xl border border-border bg-panel p-4">
            <h2 className="text-[13px] font-semibold">预览与下载</h2>
            <div className="grid min-h-[220px] flex-1 place-items-center rounded-xl border border-dashed border-border bg-panel-subtle p-4">
              {preview ? (
                <img src={preview} alt="二维码预览" className="max-h-[260px] max-w-full rounded-lg bg-white p-2 shadow-sm" />
              ) : (
                <div className="text-center text-muted-foreground">
                  <QrCode className="mx-auto size-8 opacity-50" strokeWidth={1.5} />
                  <p className="mt-2 text-[11px]">{content.trim() ? "正在生成…" : "生成后在这里预览和下载"}</p>
                </div>
              )}
            </div>
            <Button variant="default" className="w-full" disabled={!preview} onClick={download}>
              <Download className="size-3.5" />下载 {format.toUpperCase()}
            </Button>
          </section>
        </div>
      </div>
    </div>
  );
}
