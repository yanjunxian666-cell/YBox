import { Filter, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import type { ColumnInfo, DataFilter } from "@/types/domain";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { FILTER_OPERATORS } from "./data-browser-utils";

export function FilterBuilder({
  columns,
  filters,
  onApply,
}: {
  columns: ColumnInfo[];
  filters: DataFilter[];
  onApply: (filters: DataFilter[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DataFilter[]>(filters);

  const show = () => {
    setDraft(filters);
    setOpen(true);
  };

  const updateFilter = (index: number, patch: Partial<DataFilter>) => {
    setDraft((current) => current.map((filter, position) => (position === index ? { ...filter, ...patch } : filter)));
  };

  return (
    <>
      <Button onClick={show} aria-haspopup="dialog" className={filters.length > 0 ? "border-primary/30 bg-primary-soft text-primary" : undefined}>
        <Filter className="size-3.5" /> 筛选
        {filters.length > 0 && <span className="rounded bg-primary/15 px-1.5 text-[11px]">{filters.length}</span>}
      </Button>
      <Modal
        open={open}
        onOpenChange={setOpen}
        title="筛选条件"
        description="只显示同时满足以下条件的记录。"
        className="max-w-[620px]"
        footer={(
          <>
            <Button variant="ghost" onClick={() => setDraft([])} disabled={!draft.length}>清空</Button>
            <Button variant="default" onClick={() => { onApply(draft); setOpen(false); }}>应用筛选</Button>
          </>
        )}
      >
        <div className="space-y-2">
          {draft.length === 0 && (
            <div className="rounded-lg border border-dashed border-border bg-panel-subtle py-7 text-center text-xs text-muted-foreground">
              暂无筛选条件
            </div>
          )}
          {draft.map((filter, index) => {
            const noValue = filter.operator === "is_null" || filter.operator === "not_null";
            return (
              <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,1fr)_auto] items-center gap-2">
                <Select value={filter.column} onChange={(event) => updateFilter(index, { column: event.target.value })} aria-label={`条件 ${index + 1} 的字段`}>
                  {columns.map((column) => <option key={column.name} value={column.name}>{column.name}</option>)}
                </Select>
                <Select
                  value={filter.operator}
                  onChange={(event) => updateFilter(index, { operator: event.target.value as DataFilter["operator"] })}
                  aria-label={`条件 ${index + 1} 的运算符`}
                >
                  {FILTER_OPERATORS.map((operator) => <option key={operator.value} value={operator.value}>{operator.label}</option>)}
                </Select>
                <Input
                  value={filter.value ?? ""}
                  onChange={(event) => updateFilter(index, { value: event.target.value })}
                  disabled={noValue}
                  placeholder={noValue ? "无需值" : "比较值"}
                  aria-label={`条件 ${index + 1} 的值`}
                />
                <Button
                  variant="danger-ghost"
                  size="icon"
                  onClick={() => setDraft((current) => current.filter((_, position) => position !== index))}
                  aria-label={`移除条件 ${index + 1}`}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            );
          })}
        </div>
        <Button
          className="mt-3"
          onClick={() => setDraft((current) => [...current, { column: columns[0]?.name ?? "", operator: "contains", value: "" }])}
          disabled={columns.length === 0}
        >
          <Plus className="size-3.5" /> 添加条件
        </Button>
      </Modal>
    </>
  );
}

