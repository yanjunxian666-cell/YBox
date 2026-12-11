import { KeyRound, LoaderCircle, Save } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import type { ColumnInfo } from "../../types/domain";
import { cn } from "../../lib/utils";
import { Button } from "../ui/Button";
import { Input, Select, Textarea } from "../ui/Input";
import { Modal } from "../ui/Modal";
import {
  columnDefaultValue,
  isBooleanColumn,
  isGeneratedOnInsert,
  isJsonColumn,
  isTextColumn,
  primaryKeyColumns,
  rowKeyValues,
  serializeCellValue,
} from "./data-browser-utils";
import type { DataRow } from "../../types/domain";

export interface RowEditorTarget {
  mode: "insert" | "update";
  row?: DataRow;
}

export function RowEditorDialog({
  open,
  target,
  columns,
  onClose,
  onSubmit,
}: {
  open: boolean;
  target: RowEditorTarget | null;
  columns: ColumnInfo[];
  onClose: () => void;
  onSubmit: (values: Record<string, string | null>, mode: "insert" | "update", keys?: Record<string, string | null>) => Promise<unknown>;
}) {
  const keyColumns = useMemo(() => primaryKeyColumns(columns), [columns]);
  const initialValues = useMemo(() => {
    if (!target) return {};
    if (target.mode === "update" && target.row) {
      return Object.fromEntries(columns.map((column) => [column.name, serializeCellValue(target.row?.values[column.name]) ?? ""]));
    }
    return Object.fromEntries(columns.map((column) => [column.name, columnDefaultValue(column)]));
  }, [columns, target]);
  const [values, setValues] = useState<Record<string, string>>(initialValues);
  const [nullFields, setNullFields] = useState<Set<string>>(
    () =>
      new Set(
        columns
          .filter((column) => target?.mode === "update" && target.row
            ? target.row.values[column.name] === null || target.row.values[column.name] === undefined
            : isGeneratedOnInsert(column, keyColumns))
          .map((column) => column.name),
      ),
  );
  const [submitting, setSubmitting] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  if (!target || !open) return null;

  const setValue = (column: ColumnInfo, value: string) => {
    setValues((current) => ({ ...current, [column.name]: value }));
    setValidationError(null);
  };

  const submit = async () => {
    const missing = columns.filter(
      (column) =>
        !column.nullable &&
        (target.mode === "update" || !isGeneratedOnInsert(column, keyColumns)) &&
        !nullFields.has(column.name) &&
        !values[column.name]?.trim(),
    );
    if (missing.length > 0) {
      setValidationError(`必填字段不能为空：${missing.map((column) => column.name).join("、")}`);
      return;
    }
    if (target.mode === "update" && keyColumns.length === 0) {
      setValidationError("该表没有声明主键，无法安全更新行。");
      return;
    }
    if (target.mode === "update" && columns.every((column) => keyColumns.some((key) => key.name === column.name))) {
      setValidationError("该表只有主键字段，没有可更新的数据。");
      return;
    }
    setSubmitting(true);
    try {
      const nonEmpty = Object.fromEntries(
        Object.entries(values)
          .filter(
            ([name, value]) => {
              const column = columns.find((candidate) => candidate.name === name);
              if (target.mode === "update") {
                return value !== "" || column?.nullable || column?.auto_increment || nullFields.has(name);
              }
              return value !== "" || nullFields.has(name);
            },
          )
          .filter(
            ([name]) =>
              target.mode !== "update" ||
              !keyColumns.some((column) => column.name === name),
          )
          .map(([name, value]) => [name, nullFields.has(name) ? null : value]),
      );
      if (target.mode === "insert") {
        await onSubmit(nonEmpty, "insert");
      } else if (target.row) {
        const keyValues = rowKeyValues(target.row, keyColumns);
        await onSubmit(nonEmpty, "update", keyValues);
      }
      onClose();
    } catch (error) {
      toast.error("保存失败", { description: error instanceof Error ? error.message : String(error) });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={(nextOpen) => !nextOpen && !submitting && onClose()}
      title={target.mode === "insert" ? "新增记录" : "编辑记录"}
      description={
        target.mode === "insert"
          ? "未填写且可为 NULL 的字段将使用 NULL；自增字段请留空。"
          : "更新通过完整主键定位当前行，不会执行无 WHERE 条件更新。"
      }
      className="max-w-2xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>取消</Button>
          <Button onClick={() => void submit()} disabled={submitting}>
            {submitting ? <LoaderCircle className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            {submitting ? "保存中…" : "保存"}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {validationError && (
          <div className="rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
            {validationError}
          </div>
        )}
        {columns.map((column) => {
          const isKey = keyColumns.some((key) => key.name === column.name);
          const value = values[column.name] ?? "";
          const disabled = submitting || (target.mode === "update" && isKey);
          return (
            <label key={column.name} className="grid grid-cols-[180px_1fr] items-start gap-3">
              <span className="pt-2 text-xs">
                <span className="inline-flex items-center gap-1 font-medium">
                  {isKey && <KeyRound className="h-3 w-3 text-warning" />}
                  {column.name}
                </span>
                <span className="mt-1 block text-[10px] text-muted-foreground">
                  {column.data_type}
                  {column.nullable ? " · NULL" : " · NOT NULL"}
                  {column.auto_increment ? " · 自增" : ""}
                </span>
                {column.nullable && (
                  <button
                    type="button"
                    className={cn(
                      "mt-1 rounded border px-1.5 py-0.5 font-mono text-[9px]",
                      nullFields.has(column.name)
                        ? "border-primary/30 bg-primary-soft text-primary"
                        : "border-border text-muted-foreground hover:bg-muted",
                    )}
                    disabled={disabled}
                    onClick={() =>
                      setNullFields((current) => {
                        const next = new Set(current);
                        if (next.has(column.name)) next.delete(column.name);
                        else next.add(column.name);
                        return next;
                      })
                    }
                  >
                    NULL
                  </button>
                )}
              </span>
              <span>
                {isBooleanColumn(column) ? (
                  <Select value={nullFields.has(column.name) ? "" : value} onChange={(event) => setValue(column, event.target.value)} disabled={disabled || nullFields.has(column.name)}>
                    <option value="">NULL</option>
                    <option value="1">true</option>
                    <option value="0">false</option>
                  </Select>
                ) : isTextColumn(column) && column.name.length < 100 && !isJsonColumn(column) ? (
                  <Textarea
                    value={value}
                    onChange={(event) => setValue(column, event.target.value)}
                    disabled={disabled || nullFields.has(column.name)}
                    rows={2}
                    placeholder={column.nullable ? "NULL" : "必填"}
                  />
                ) : (
                  <Input
                    value={value}
                    onChange={(event) => setValue(column, event.target.value)}
                    disabled={disabled || nullFields.has(column.name)}
                    placeholder={column.nullable ? "NULL" : "必填"}
                  />
                )}
                {target.mode === "update" && isKey && (
                  <span className="mt-1 block text-[10px] text-muted-foreground">主键用于定位记录，不可修改</span>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </Modal>
  );
}

