import { memo } from "react";

export function niceSpeedScale(value: number) {
  return [10, 20, 50, 100, 200, 500, 1000, 2500, 5000, 10000].find(max => value * 1.08 <= max)
    ?? Math.ceil(value / 1000) * 1000;
}

export const SpeedGauge = memo(function SpeedGauge({ value, max, label, color }: {
  value?: number; max: number; label: string; color: string;
}) {
  const fraction = Math.min(1, Math.max(0, (value ?? 0) / max));
  const arc = "M 43.63 196.37 A 108 108 0 1 1 196.37 196.37";
  return (
    <svg viewBox="0 0 240 218" className="mx-auto w-full max-w-[320px] tabular-nums"
      role="img" aria-label={label + "仪表"} style={{ color }}>
      <path d={arc} fill="none" stroke="var(--muted)" strokeWidth="10" strokeLinecap="round" />
      <path d={arc} fill="none" stroke="currentColor" strokeWidth="10" strokeLinecap="round"
        pathLength={1} strokeDasharray="1 1" strokeDashoffset={1 - fraction} opacity={fraction ? 1 : 0}
        className="motion-safe:transition-[stroke-dashoffset,color] motion-safe:duration-200 motion-safe:ease-out" />
      <g style={{ transformOrigin: "120px 120px", transform: "rotate(" + (fraction * 270 - 135) + "deg)" }}
        className="motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out">
        {value !== undefined && <circle cx="120" cy="12" r="3" fill="var(--panel)" />}
      </g>
      {Array.from({ length: 41 }, (_, index) => {
        const angle = (135 + index * 6.75) * Math.PI / 180;
        const x = (r: number) => 120 + r * Math.cos(angle);
        const y = (r: number) => 120 + r * Math.sin(angle);
        const major = index % 5 === 0;
        return <g key={index}>
          <line x1={x(98)} y1={y(98)} x2={x(major ? 91 : 95)} y2={y(major ? 91 : 95)}
            stroke={value !== undefined && index / 40 <= fraction ? "currentColor" : major ? "var(--muted-foreground)" : "var(--border-strong)"} />
          {major && <text x={x(80)} y={y(80) + 3} fontSize="9" textAnchor="middle" fill="var(--muted-foreground)">
            {Number((max * index / 40).toFixed(2))}
          </text>}
        </g>;
      })}
      <g style={{ transformOrigin: "120px 120px", transform: "rotate(" + (fraction * 270 - 135) + "deg)" }}
        className="motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out">
        <path d="M116 120 L119 57 Q120 52 121 57 L124 120Z" fill="var(--foreground)" />
      </g>
      <circle cx="120" cy="120" r="6" fill="var(--panel)" stroke="currentColor" strokeWidth="3" />
      <g textAnchor="middle">
        <text x="120" y="170" fontSize={(value ?? 0) >= 1000 ? 21 : 26} fontWeight="600" fill="var(--foreground)">
          {value === undefined ? "—" : value.toFixed(2)}
        </text>
        <text x="120" y="185" fontSize="10" fill="var(--muted-foreground)">Mbps</text>
        <text x="120" y="207" fontSize="10" fill="var(--foreground)">{label}</text>
      </g>
    </svg>
  );
});
