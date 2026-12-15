import { useLayoutEffect, useRef, useState } from "react";

export function WorkspaceResizeHandle({ controls, label, width, min, max, initial, right, onResize }: {
  controls: string;
  label: string;
  width: number;
  min: number;
  max: number;
  initial: number;
  right?: boolean;
  onResize: (width: number) => void;
}) {
  const drag = useRef<{ pointerId: number; x: number; width: number } | null>(null);
  const frame = useRef<number | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const direction = right ? -1 : 1;
  const clamp = (value: number) => Math.min(max, Math.max(min, Math.round(value)));

  // Keep pointer updates local. Only the committed width goes through AppShell.
  useLayoutEffect(() => {
    if (preview === null) return;
    const pane = document.getElementById(controls);
    pane?.style.setProperty("--preview-width", preview + "px");
    return () => { pane?.style.removeProperty("--preview-width"); };
  }, [controls, preview]);

  useLayoutEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
  }, []);

  const finishDrag = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    drag.current = null;
    setPreview(null);
    setDragging(false);
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-controls={controls}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={preview ?? width}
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
        const next = clamp(start.width + (event.clientX - start.x) * direction);
        if (frame.current !== null) cancelAnimationFrame(frame.current);
        frame.current = requestAnimationFrame(() => {
          frame.current = null;
          setPreview(next);
        });
      }}
      onPointerUp={(event) => {
        const start = drag.current;
        if (start?.pointerId !== event.pointerId) return;
        finishDrag();
        const next = clamp(start.width + (event.clientX - start.x) * direction);
        if (next !== start.width) onResize(next);
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointerId === event.pointerId) finishDrag();
      }}
      onDoubleClick={() => onResize(clamp(initial))}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 32 : 8;
        const next = { ArrowLeft: width - step * direction, ArrowRight: width + step * direction, Home: min, End: max }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        onResize(clamp(next));
      }}
    >
      <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-px bg-border" />
      <span aria-hidden="true" className="pointer-events-none z-[1] h-7 w-0.5 rounded-full bg-border-strong group-hover:bg-primary group-focus-visible:bg-primary group-data-[dragging=true]:bg-primary" />
    </div>
  );
}
