import { Plus, Trash2, X } from "lucide-react";
import { useState } from "react";
import type { ColumnInfo, DataFilter } from "../../types/domain";
import { Button } from "../ui/Button";
import { Input, Select } from "../ui/Input";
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
    <div className="relative">
      <Button onClick={show} className={filters.length > 0 ? "border-primary/30 bg-primary-soft text-primary" : undefined}>
        <Plus className="h-3.5 w-3.5" /> 筛选
        {filters.length > 0 && <span className="rounded bg-primary/15 px-1.5 text-[10px]">{filters.length}</span>}
      </Button>
      {open && (
        <>
          <button className="fixed inset-0 z-20 cursor-default" aria-label="关闭筛选" onClick={() => setOpen(false)} />
          <div className="absolute left-0 top-9 z-30 w-[560px] rounded-lg border border-border bg-panel p-4 shadow-xl">
            <div className="mb-3 flex items-center justify-between">
              <div>
                <h3 className="text-xs font-semibold">筛选条件</h3>
                <p className="mt-0.5 text-[10px] text-muted-foreground">多个条件按 AND 组合，值由后端参数化绑定。</p>
              </div>
              <button className="rounded p-1 text-muted-foreground hover:bg-muted" onClick={() => setOpen(false)} aria-label="关闭">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <div className="max-h-72 space-y-2 overflow-y-auto">
              {draft.length === 0 && <div className="py-6 text-center text-xs text-muted-foreground">暂无筛选条件</div>}
              {draft.map((filter, index) => {
                const noValue = filter.operator === "is_null" || filter.operator === "not_null";
                return (
                  <div key={index} className="flex items-center gap-2">
                    <Select value={filter.column} onChange={(event) => updateFilter(index, { column: event.target.value })} className="w-40">
                      {columns.map((column) => <option key={column.name} value={column.name}>{column.name}</option>)}
                    </Select>
                    <Select
                      value={filter.operator}
                      onChange={(event) => updateFilter(index, { operator: event.target.value as DataFilter["operator"] })}
                      className="w-32"
                    >
                      {FILTER_OPERATORS.map((operator) => <option key={operator.value} value={operator.value}>{operator.label}</option>)}
                    </Select>
                    <Input
                      value={filter.value ?? ""}
                      onChange={(event) => updateFilter(index, { value: event.target.value })}
                      disabled={noValue}
                      placeholder={noValue ? "无需值" : "比较值"}
                      className="flex-1"
                    />
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => setDraft((current) => current.filter((_, position) => position !== index))}
                      title="移除条件"
                    >
                      <Trash2 className="h-3.5 w-3.5 text-danger" />
                    </Button>
                  </div>
                );
              })}
            </div>
            <div className="mt-3 flex items-center justify-between border-t border-border pt-3">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setDraft((current) => [...current, { column: columns[0]?.name ?? "", operator: "contains", value: "" }])}
                disabled={columns.length === 0}
              >
                <Plus className="h-3 w-3" /> 添加条件
              </Button>
              <div className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => setDraft([])}>清空</Button>
                <Button size="sm" onClick={() => { onApply(draft); setOpen(false); }}>应用筛选</Button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

