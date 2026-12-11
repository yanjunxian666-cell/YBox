import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { ColumnInfo } from "../../types/domain";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { displayCellValue } from "./data-browser-utils";

export function CellDetailDialog({
  column,
  value,
  onClose,
}: {
  column: ColumnInfo | null;
  value: unknown;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const text = displayCellValue(value);
  let formatted = text;
  try {
    if (value !== null && typeof value === "object") formatted = JSON.stringify(value, null, 2);
    else if (typeof value === "string" && /^[\[{]/.test(value.trim())) formatted = JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    formatted = text;
  }

  useEffect(() => setCopied(false), [column?.name, text]);

  return (
    <Modal
      open={column !== null}
      onOpenChange={(open) => !open && onClose()}
      title={column ? `${column.name} · 单元格详情` : "单元格详情"}
      description={column ? `${column.data_type}${column.nullable ? " · NULL" : " · NOT NULL"}` : undefined}
      className="max-w-3xl"
      footer={
        <>
          <span className="mr-auto text-[11px] text-muted-foreground">{text.length.toLocaleString()} 字符</span>
          <Button
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(text);
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              } catch {
                toast.error("无法复制单元格内容");
              }
            }}
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? "已复制" : "复制原始值"}
          </Button>
          <Button variant="ghost" onClick={onClose}>关闭</Button>
        </>
      }
    >
      {value === null || value === undefined ? (
        <div className="rounded-lg border border-dashed border-border bg-panel-subtle px-4 py-10 text-center text-sm italic text-muted-foreground">
          NULL
        </div>
      ) : (
        <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-panel-subtle p-4 font-mono text-xs leading-6 text-foreground">
          {formatted}
        </pre>
      )}
    </Modal>
  );
}

