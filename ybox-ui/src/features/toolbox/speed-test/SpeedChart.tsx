import { memo, useId, useLayoutEffect, useRef, useState } from "react";
import { niceSpeedScale } from "./SpeedGauge";
import type { TransferResult } from "./speed-test-api";

export const SpeedChart = memo(function SpeedChart({ samples, label, color, durationMs }: {
  samples: TransferResult[]; label: string; color: string; durationMs?: number;
}) {
  const id = useId().replace(/:/g, "");
  const line = useRef<SVGPathElement>(null);
  const last = samples.at(-1);
  const peak = Math.max(0, ...samples.map(s => s.mbps));
  const max = niceSpeedScale(peak);
  const [cursor, setCursor] = useState<number>();
  const duration = Math.max(durationMs ?? 0, last?.elapsedMs ?? 0);
  const points = samples.map(({ mbps, elapsedMs }) => ({
    x: 3 + (elapsedMs / Math.max(1, duration)) * 294,
    y: 71 - Math.min(1, mbps / max) * 65,
  }));
  const path = points.map(({ x, y }, i) => (i ? "L" : "M") + x.toFixed(2) + " " + y.toFixed(2)).join(" ");
  const end = points.at(-1);
  const previous = points.at(-2);
  const segment = end && previous ? Math.hypot(end.x - previous.x, end.y - previous.y) : 0;
  useLayoutEffect(() => {
    const node = line.current;
    if (!node?.animate || !segment || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // Reveal only the newest segment. Completed samples stay at their measured positions.
    const length = node.getTotalLength();
    const animation = node.animate([
      { strokeDasharray: length + " " + length, strokeDashoffset: Math.min(segment, length) },
      { strokeDasharray: length + " " + length, strokeDashoffset: 0 },
    ], { duration: 65, easing: "ease-out" });
    return () => animation.cancel();
  }, [last, segment]);

  const focus = cursor === undefined ? undefined : points[cursor];
  const point = cursor === undefined ? undefined : samples[cursor];
  return <div className="mt-auto pt-2">
    <svg viewBox="0 0 300 76" preserveAspectRatio="none" role="img" aria-label={label + "实时速度曲线"}
      className="h-[76px] w-full focus-visible:outline-primary" style={{ color, cursor: last ? "crosshair" : undefined }}
      tabIndex={last ? 0 : undefined}
      onPointerMove={event => {
        if (!last) return;
        const box = event.currentTarget.getBoundingClientRect();
        const x = (event.clientX - box.left) / box.width * 300;
        const nearest = points.reduce((best, p, i) => Math.abs(p.x - x) < Math.abs(points[best].x - x) ? i : best, 0);
        setCursor(nearest);
      }}
      onPointerLeave={() => setCursor(undefined)}
      onBlur={() => setCursor(undefined)}
      onKeyDown={event => {
        if (!last) return;
        if (event.key === "Escape") setCursor(undefined);
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const step = event.key === "ArrowLeft" ? -1 : 1;
        setCursor(index => Math.max(0, Math.min(points.length - 1, (index ?? (step > 0 ? -1 : points.length)) + step)));
      }}>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".44" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".04" />
        </linearGradient>
      </defs>
      {[6, 38.5, 71].map(y => <line key={y} x1="0" x2="300" y1={y} y2={y} stroke="var(--border)"
        strokeDasharray={y === 71 ? undefined : "3 4"} vectorEffect="non-scaling-stroke" />)}
      {end && <>
        {points.length > 1 && <>
          <path d={path + " L" + end.x + " 71 L" + points[0].x + " 71 Z"} fill={"url(#" + id + ")"} />
          <path d={path} fill="none" ref={line} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
        </>}
        <g style={{ transform: "translate(" + end.x + "px," + end.y + "px)" }}
          className="motion-safe:transition-transform motion-safe:duration-75 motion-safe:ease-linear">
          <circle r="5" fill="currentColor" opacity=".18" />
          <circle r="2.6" fill="currentColor" />
        </g>
      </>}
      {focus && <g>
        <line x1={focus.x} y1={2} x2={focus.x} y2={73} stroke="var(--muted-foreground)" strokeDasharray="3 2" />
        <circle cx={focus.x} cy={focus.y} r={3.5} fill="var(--panel)" stroke="currentColor" strokeWidth="2" />
      </g>}
    </svg>
    <div className="flex justify-between text-[10px] tabular-nums text-muted-foreground">
      {point ? <>
        <span className="font-medium text-foreground">{point.mbps.toFixed(2)} Mbps</span>
        <span>{(point.elapsedMs / 1000).toFixed(2)} s</span>
      </> : <>
        <span>{last ? "峰值 " + peak.toFixed(2) + " Mbps" : "等待采样"}</span>
        {last && <span>{(duration / 1000).toFixed(2)} s</span>}
      </>}
    </div>
  </div>;
});
