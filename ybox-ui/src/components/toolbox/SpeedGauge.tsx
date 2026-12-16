import { useId } from "react";

export function niceSpeedScale(value: number) {
  const scales = [10, 20, 50, 100, 200, 500, 1000, 2500, 5000, 10000];
  return scales.find((scale) => value * 1.15 <= scale) ?? Math.ceil(value / 1000) * 1000;
}

export function SpeedGauge({
  value,
  max,
  label,
  pending,
}: {
  value?: number;
  max: number;
  label: string;
  pending?: boolean;
}) {
  const gradientId = useId().replace(/:/g, "");
  const fraction = pending || value === undefined || max <= 0
    ? 0
    : Math.max(0, Math.min(1, value / max));
  const cx = 120;
  const cy = 112;
  const radius = 84;
  const arcPath = `M ${cx - radius} ${cy} A ${radius} ${radius} 0 0 1 ${cx + radius} ${cy}`;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const point = (tick: number, tickRadius: number) => {
    const angle = Math.PI - tick * Math.PI;
    return { x: cx + tickRadius * Math.cos(angle), y: cy - tickRadius * Math.sin(angle) };
  };
  const display = pending
    ? "…"
    : value === undefined
      ? "—"
      : value.toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 2 });

  return (
    <div className="flex w-full flex-col items-center">
      <svg viewBox="0 0 240 132" className="w-full max-w-[260px]" role="img" aria-label={`${label}仪表`}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="var(--primary)" />
            <stop offset="100%" stopColor="var(--success)" />
          </linearGradient>
        </defs>
        <path d={arcPath} fill="none" stroke="var(--muted)" strokeWidth="12" strokeLinecap="round" pathLength={100} />
        <path
          d={arcPath}
          fill="none"
          stroke={`url(#${gradientId})`}
          strokeWidth="12"
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray={`${fraction * 100} 100`}
        />
        {ticks.map((tick) => {
          const inner = point(tick, radius - 16);
          const outer = point(tick, radius - 5);
          const labelPoint = point(tick, radius - 28);
          return (
            <g key={tick}>
              <line x1={inner.x} y1={inner.y} x2={outer.x} y2={outer.y} stroke="var(--border-strong)" strokeWidth="1.5" />
              <text x={labelPoint.x} y={labelPoint.y + 3} textAnchor="middle" fontSize="8" fill="var(--muted-foreground)">
                {Math.round(max * tick)}
              </text>
            </g>
          );
        })}
        <g
          style={{
            transform: `rotate(${fraction * 180}deg)`,
            transformOrigin: `${cx}px ${cy}px`,
            transition: "transform 180ms ease-out",
          }}
        >
          <line
            x1={cx}
            y1={cy}
            x2={cx - radius + 26}
            y2={cy}
            stroke="var(--foreground)"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        </g>
        <circle cx={cx} cy={cy} r="7" fill="var(--panel)" stroke="var(--foreground)" strokeWidth="2.5" />
      </svg>
      <p className="-mt-1 flex items-baseline gap-1.5 tabular-nums">
        <span className="text-[26px] font-semibold leading-none">{display}</span>
        <span className="text-[11px] text-muted-foreground">Mbps</span>
      </p>
      <p className="mt-1 text-[11px] text-muted-foreground">{label}</p>
    </div>
  );
}
