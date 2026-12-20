import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";

export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  className,
  blurBackdrop = true,
  showClose = true,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  blurBackdrop?: boolean;
  showClose?: boolean;
}) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className={cn("dialog-overlay fixed inset-0 z-50 bg-black/40", blurBackdrop && "backdrop-blur-[2px]")} />
        <Dialog.Content
          className={cn(
            "dialog-content fixed left-1/2 top-1/2 z-50 max-h-[88vh] w-[calc(100vw-48px)] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-border/80 bg-panel shadow-[0_24px_70px_-20px_rgba(15,23,42,0.38)]",
            className,
          )}
        >
          <div className="flex items-start justify-between border-b border-border px-6 py-4">
            <div>
              <Dialog.Title className="text-[15px] font-semibold tracking-tight">{title}</Dialog.Title>
              {description && <Dialog.Description className="mt-1 text-xs leading-5 text-muted-foreground">{description}</Dialog.Description>}
            </div>
            {showClose && (
              <Dialog.Close asChild>
                <button className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" aria-label="关闭">
                  <X className="h-4 w-4" />
                </button>
              </Dialog.Close>
            )}
          </div>
          <div className="max-h-[calc(88vh-130px)] overflow-y-auto p-6">{children}</div>
          {footer && <div className="flex items-center justify-end gap-2 border-t border-border bg-panel-subtle/80 px-6 py-3.5">{footer}</div>}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

