import { useRef, useState } from "react";

export function WorkspaceResizeHandle({ controls, label, width, min, max, initial, right, onResize, onCancel }: {
  controls: string;
  label: string;
  width: number;
  min: number;
  max: number;
  initial: number;
  right?: boolean;
  onResize: (width: number, commit: boolean) => void;
  onCancel: () => void;
}) {
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const direction = right ? -1 : 1;
  const clamp = (value: number) => Math.min(max, Math.max(min, Math.round(value)));

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-controls={controls}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={width}
      title={`${label}（双击恢复默认）`}
      data-dragging={dragging || undefined}
      className="group relative z-[1] grid w-1.5 shrink-0 touch-none cursor-col-resize place-items-center bg-panel outline-none hover:bg-muted focus-visible:bg-muted data-[dragging=true]:bg-primary-soft"
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointerId: event.pointerId, x: event.clientX, width };
        setDragging(true);
      }}
      onPointerMove={(event) => {
        const start = drag.current;
        if (start?.pointerId !== event.pointerId) return;
        onResize(clamp(start.width + (event.clientX - start.x) * direction), false);
      }}
      onPointerUp={(event) => {
        const start = drag.current;
        if (start?.pointerId !== event.pointerId) return;
        drag.current = null;
        setDragging(false);
        const next = clamp(start.width + (event.clientX - start.x) * direction);
        if (next !== start.width) onResize(next, true);
        else onCancel();
      }}
      onLostPointerCapture={() => {
        if (!drag.current) return;
        drag.current = null;
        setDragging(false);
        onCancel();
      }}
      onDoubleClick={() => onResize(clamp(initial), true)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 32 : 8;
        const next = { ArrowLeft: width - step * direction, ArrowRight: width + step * direction, Home: min, End: max }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        onResize(clamp(next), true);
      }}
    >
      <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-px bg-border" />
      <span aria-hidden="true" className="pointer-events-none z-[1] h-7 w-0.5 rounded-full bg-border-strong group-hover:bg-primary group-focus-visible:bg-primary group-data-[dragging=true]:bg-primary" />
    </div>
  );
}
