import * as React from "react";
import { Eye, EyeOff } from "lucide-react";
import { cn } from "../../lib/utils";

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...props }, ref) => (
    <input
      ref={ref}
      className={cn(
        "h-8 w-full rounded-lg border border-border bg-panel px-2.5 text-xs text-foreground shadow-xs outline-none transition-colors placeholder:text-muted-foreground/70 hover:border-border-strong focus:border-primary/60 focus:ring-2 focus:ring-primary/15 disabled:opacity-50",
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = "Input";

export interface PasswordInputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  /** 左侧装饰图标，如钥匙或锁 */
  icon?: React.ReactNode;
  /** 用于生成显隐按钮的无障碍文案，默认为“密码” */
  visibilityLabel?: string;
}

export const PasswordInput = React.forwardRef<HTMLInputElement, PasswordInputProps>(
  ({ className, icon, disabled, value, visibilityLabel = "密码", ...props }, ref) => {
    const [revealed, setRevealed] = React.useState(false);
    const masked = !revealed && typeof value === "string" && value.length > 0;
    return (
      <div className="group relative">
        {icon && (
          <span className="pointer-events-none absolute left-2.5 top-1/2 flex -translate-y-1/2 text-muted-foreground transition-colors group-focus-within:text-primary">
            {icon}
          </span>
        )}
        <Input
          {...props}
          ref={ref}
          type={revealed ? "text" : "password"}
          value={value}
          disabled={disabled}
          className={cn(icon && "pl-8", "pr-9", masked && "tracking-[0.12em]", className)}
        />
        <button
          type="button"
          disabled={disabled}
          aria-label={`${revealed ? "隐藏" : "显示"}${visibilityLabel}`}
          aria-pressed={revealed}
          title={`${revealed ? "隐藏" : "显示"}${visibilityLabel}`}
          onClick={() => setRevealed((current) => !current)}
          className="absolute right-1.5 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-all hover:bg-muted hover:text-foreground active:scale-90 disabled:pointer-events-none disabled:opacity-40"
        >
          {revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
        </button>
      </div>
    );
  },
);
PasswordInput.displayName = "PasswordInput";

export const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea
    ref={ref}
    className={cn(
      "w-full rounded-lg border border-border bg-panel px-2.5 py-2 text-xs text-foreground shadow-xs outline-none transition-colors placeholder:text-muted-foreground/70 hover:border-border-strong focus:border-primary/60 focus:ring-2 focus:ring-primary/15 disabled:opacity-50",
      className,
    )}
    {...props}
  />
));
Textarea.displayName = "Textarea";

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement>>(
  ({ className, ...props }, ref) => (
    <select
      ref={ref}
      className={cn(
        "h-8 rounded-lg border border-border bg-panel px-2 text-xs text-foreground shadow-xs outline-none transition-colors hover:border-border-strong focus:border-primary/60 focus:ring-2 focus:ring-primary/15 disabled:opacity-50",
        className,
      )}
      {...props}
    />
  ),
);
Select.displayName = "Select";

