import { Check, Copy, LoaderCircle, Save } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { ColumnInfo } from "@/types/domain";
import { cn } from "@/lib/utils";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/Button";
import { Select, Textarea } from "@/components/ui/Input";
import { displayCellValue, isBooleanColumn, serializeCellValue } from "./data-browser-utils";

export function CellDetailDialog({
  column,
  value,
  editable = false,
  readOnlyNote,
  onClose,
  onSave,
}: {
  column: ColumnInfo | null;
  value: unknown;
  editable?: boolean;
  readOnlyNote?: string;
  onClose: () => void;
  onSave?: (value: string | null) => Promise<void>;
}) {
  const isNull = value === null || value === undefined;
  const displayText = displayCellValue(value);
  const originalSerialized = serializeCellValue(value);
  const booleanColumn = column ? isBooleanColumn(column) : false;
  const initialText = isNull
    ? ""
    : booleanColumn
      ? originalSerialized === "1" || originalSerialized?.toLowerCase() === "true" ? "1" : "0"
      : typeof value === "object"
        ? JSON.stringify(value, null, 2)
        : originalSerialized ?? "";
  const canEdit = editable && Boolean(onSave);
  const [copied, setCopied] = useState(false);
  const [text, setText] = useState(initialText);
  const [nullValue, setNullValue] = useState(isNull);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  let formatted = displayText;
  try {
    if (value !== null && typeof value === "object") formatted = JSON.stringify(value, null, 2);
    else if (typeof value === "string" && /^[\[{]/.test(value.trim())) formatted = JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    formatted = displayText;
  }

  useEffect(() => setCopied(false), [column?.name, displayText]);

  const submit = async () => {
    if (!column || !onSave) return;
    if (!column.nullable && !nullValue && text.trim() === "") {
      setError("必填字段不能为空。");
      return;
    }
    if (nullValue === isNull && (nullValue || text === initialText)) {
      setError("没有需要保存的更改。");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSave(nullValue ? null : text);
      onClose();
    } catch (saveError) {
      toast.error("保存失败", { description: saveError instanceof Error ? saveError.message : String(saveError) });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={column !== null}
      onOpenChange={(open) => !open && !submitting && onClose()}
      title={column ? `${column.name} · 单元格详情` : "单元格详情"}
      description={column ? `${column.data_type}${column.nullable ? " · NULL" : " · NOT NULL"}${canEdit ? " · 可直接修改后保存" : ""}` : undefined}
      className="max-w-3xl"
      footer={
        <>
          <span className="mr-auto text-caption text-muted-foreground">
            {(canEdit && nullValue ? 0 : text.length).toLocaleString()} 字符
          </span>
          <Button
            variant="ghost"
            disabled={submitting}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(displayText);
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
          {canEdit ? (
            <>
              <Button variant="ghost" disabled={submitting} onClick={onClose}>取消</Button>
              <Button onClick={() => void submit()} disabled={submitting}>
                {submitting ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                {submitting ? "保存中…" : "保存"}
              </Button>
            </>
          ) : (
            <Button variant="ghost" onClick={onClose}>关闭</Button>
          )}
        </>
      }
    >
      {!canEdit ? (
        <>
          {value === null || value === undefined ? (
            <div className="rounded-lg border border-dashed border-border bg-panel-subtle px-4 py-10 text-center text-sm italic text-muted-foreground">
              NULL
            </div>
          ) : (
            <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-panel-subtle p-4 font-mono text-xs leading-6 text-foreground">
              {formatted}
            </pre>
          )}
          {readOnlyNote && <p className="mt-2 text-caption text-muted-foreground">{readOnlyNote}</p>}
        </>
      ) : (
        <>
          {error && (
            <p role="alert" className="mb-3 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
              {error}
            </p>
          )}
          {booleanColumn ? (
            <Select
              aria-label={column ? `${column.name} 单元格值` : "单元格值"}
              value={nullValue ? "" : text}
              disabled={submitting}
              onChange={(event) => {
                const next = event.target.value;
                setError(null);
                if (next === "") {
                  setNullValue(true);
                  setText("");
                } else {
                  setNullValue(false);
                  setText(next);
                }
              }}
            >
              {column?.nullable && <option value="">NULL</option>}
              <option value="1">true</option>
              <option value="0">false</option>
            </Select>
          ) : (
            <>
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-caption text-muted-foreground">修改后点击“保存”更新当前单元格。</span>
                {column?.nullable && (
                  <button
                    type="button"
                    aria-pressed={nullValue}
                    disabled={submitting}
                    onClick={() => {
                      setNullValue((current) => !current);
                      setError(null);
                    }}
                    className={cn(
                      "rounded border px-2 py-1 font-mono text-micro",
                      nullValue
                        ? "border-primary/30 bg-primary-soft text-primary"
                        : "border-border text-muted-foreground hover:bg-muted",
                    )}
                  >
                    {nullValue ? "取消 NULL" : "设为 NULL"}
                  </button>
                )}
              </div>
              <Textarea
                aria-label={column ? `${column.name} 单元格值` : "单元格值"}
                value={nullValue ? "" : text}
                onChange={(event) => {
                  setText(event.target.value);
                  setError(null);
                }}
                disabled={submitting || nullValue}
                placeholder={nullValue ? "NULL" : undefined}
                spellCheck={false}
                className="min-h-32 max-h-[55vh] resize-y font-mono db-value"
              />
            </>
          )}
        </>
      )}
    </Modal>
  );
}
