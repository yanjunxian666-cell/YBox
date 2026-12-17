import { useId } from "react";
import { LoaderCircle } from "lucide-react";
import { niceSpeedScale } from "./SpeedGauge";

export function SpeedChart({
  samples,
  placeholder,
  active,
}: {
  samples: number[];
  placeholder: string;
  active?: boolean;
}) {
  const fillId = useId().replace(/:/g, "");
  const width = 440;
  const height = 140;
  const padX = 10;
  const padTop = 16;
  const padBottom = 12;
  const peak = samples.length ? Math.max(...samples) : 0;
  const max = niceSpeedScale(peak);
  const points = samples.map((value, index) => {
    const x = samples.length <= 1
      ? width - padX
      : padX + (index / (samples.length - 1)) * (width - padX * 2);
    const y = padTop + (1 - Math.min(Math.max(value, 0), max) / max) * (height - padTop - padBottom);
    return { x, y };
  });
  const linePath = points
    .map((point, index) => `${index === 0 ? "M" : "L"} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`)
    .join(" ");
  const lastPoint = points[points.length - 1];
  const areaPath = points.length > 1
    ? `${linePath} L ${lastPoint.x.toFixed(1)} ${height - padBottom} L ${points[0].x.toFixed(1)} ${height - padBottom} Z`
    : "";

  return (
    <div className="relative h-40 w-full">
      {samples.length ? (
        <>
          <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="h-full w-full" role="img" aria-label="实时速度曲线">
            <defs>
              <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.28" />
                <stop offset="100%" stopColor="var(--primary)" stopOpacity="0" />
              </linearGradient>
            </defs>
            {[0, 0.5, 1].map((tick) => {
              const y = padTop + tick * (height - padTop - padBottom);
              return (
                <line
                  key={tick}
                  x1={padX}
                  x2={width - padX}
                  y1={y}
                  y2={y}
                  stroke="var(--border)"
                  strokeDasharray="3 4"
                  strokeWidth="1"
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}
            {areaPath && <path d={areaPath} fill={`url(#${fillId})`} />}
            {points.length > 1 && (
              <path
                d={linePath}
                fill="none"
                stroke="var(--primary)"
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            )}
            <circle cx={lastPoint.x} cy={lastPoint.y} r="3.5" fill="var(--primary)" />
          </svg>
          <span className="pointer-events-none absolute left-1 top-0 text-[10px] text-muted-foreground">
            {Math.round(max)} Mbps
          </span>
          <span className="pointer-events-none absolute bottom-0 left-1 text-[10px] text-muted-foreground">0</span>
        </>
      ) : (
        <div className="grid h-full place-items-center rounded-lg border border-dashed border-border bg-panel text-[11px] text-muted-foreground">
          {active ? (
            <span className="flex items-center gap-2">
              <LoaderCircle className="size-3.5 animate-spin" />{placeholder}
            </span>
          ) : placeholder}
        </div>
      )}
    </div>
  );
}
