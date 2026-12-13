import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";

const MIN = 32;
const MAX = 65;
const DEFAULT = 43;

export function RequestSplit({ request, response, focusResponse }: {
  request: ReactNode;
  response: ReactNode;
  focusResponse: boolean;
}) {
  const [width, setWidth] = useState(DEFAULT);
  const split = useRef<HTMLDivElement>(null);
  const clamp = (value: number) => Math.min(MAX, Math.max(MIN, Math.round(value)));

  function resize(event: PointerEvent<HTMLDivElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId) || !split.current) return;
    const bounds = split.current.getBoundingClientRect();
    if (bounds.width) setWidth(clamp((event.clientX - bounds.left) / bounds.width * 100));
  }

  function resizeWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    const next = { ArrowLeft: width - 4, ArrowRight: width + 4, Home: MIN, End: MAX }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setWidth(clamp(next));
  }

  return (
    <div
      ref={split}
      style={{ "--request-split": `${width}%` } as React.CSSProperties}
      className={focusResponse
        ? "grid min-h-0 flex-1 overflow-hidden"
        : "grid min-h-0 flex-1 grid-rows-[minmax(0,0.9fr)_minmax(0,1.1fr)] overflow-hidden @min-[700px]:grid-cols-[var(--request-split)_8px_minmax(0,1fr)] @min-[700px]:grid-rows-1"}
    >
      <section id="testing-request-pane" aria-label="请求配置" className={focusResponse ? "hidden" : "min-h-0 min-w-0 border-b border-border bg-panel @min-[700px]:border-b-0"}>{request}</section>
      {!focusResponse && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="调整请求与响应宽度"
          aria-controls="testing-request-pane testing-response-pane"
          aria-valuemin={MIN}
          aria-valuemax={MAX}
          aria-valuenow={width}
          className="group hidden cursor-col-resize touch-none items-center justify-center border-x border-border bg-panel-subtle transition-colors hover:bg-muted focus-visible:bg-muted @min-[700px]:flex"
          onPointerDown={(event) => {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={resize}
          onDoubleClick={() => setWidth(DEFAULT)}
          onKeyDown={resizeWithKeyboard}
        >
          <span className="h-7 w-0.5 rounded-full bg-border-strong group-hover:bg-muted-foreground/50 group-focus-visible:bg-muted-foreground/50" />
        </div>
      )}
      <section id="testing-response-pane" aria-label="响应结果" className="min-h-0 min-w-0 bg-panel">{response}</section>
    </div>
  );
}
