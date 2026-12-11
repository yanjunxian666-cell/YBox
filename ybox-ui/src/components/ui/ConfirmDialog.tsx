import { AlertTriangle } from "lucide-react";
import { Button } from "./Button";
import { Modal } from "./Modal";

export function ConfirmDialog({
  open,
  onOpenChange,
  onConfirm,
  title,
  description,
  confirmText = "确认",
  danger = true,
  loading = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConfirm: () => void;
  title: string;
  description: string;
  confirmText?: string;
  danger?: boolean;
  loading?: boolean;
}) {
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      className="max-w-md"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={loading}>取消</Button>
          <Button variant={danger ? "danger" : "default"} onClick={onConfirm} disabled={loading}>
            {loading ? "处理中…" : confirmText}
          </Button>
        </>
      }
    >
      <div className="flex gap-3">
        <div className={danger ? "rounded-lg bg-danger-soft p-2 text-danger" : "rounded-lg bg-primary-soft p-2 text-primary"}>
          <AlertTriangle className="h-5 w-5" />
        </div>
        <p className="pt-1 text-xs leading-6 text-muted-foreground">{description}</p>
      </div>
    </Modal>
  );
}

