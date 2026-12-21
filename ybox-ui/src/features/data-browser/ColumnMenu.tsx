import * as Dialog from "@radix-ui/react-dialog";
import { Columns3, Search } from "lucide-react";
import { useState } from "react";
import type { ColumnInfo } from "@/types/domain";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";

export function ColumnMenu({
  columns,
  hidden,
  onChange,
}: {
  columns: ColumnInfo[];
  hidden: Set<string>;
  onChange: (hidden: Set<string>) => void;
}) {
  const [search, setSearch] = useState("");
  const term = search.trim().toLocaleLowerCase();
  const visible = columns.filter((column) => !hidden.has(column.name)).length;
  const matching = columns.filter((column) =>
    [column.name, column.data_type, column.comment].some((value) => value?.toLocaleLowerCase().includes(term)),
  );
  const toggle = (name: string) => {
    const next = new Set(hidden);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    onChange(next);
  };
  return (
    <Dialog.Root modal={false} onOpenChange={(open) => { if (open) setSearch(""); }}>
      <div className="relative">
        <Dialog.Trigger asChild>
          <Button aria-label="选择显示字段">
            <Columns3 className="size-3.5" />字段
            <span className="text-[11px] text-muted-foreground">{visible}/{columns.length}</span>
          </Button>
        </Dialog.Trigger>
        <Dialog.Content aria-describedby={undefined} className="absolute right-0 top-full z-30 mt-1.5 w-60 overflow-hidden rounded-xl border border-border bg-panel shadow-lg">
          <Dialog.Title className="sr-only">选择显示字段</Dialog.Title>
          <div className="border-b border-border p-2">
            <div className="relative">
              <Search aria-hidden="true" className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
              <Input type="search" aria-label="搜索可见字段" placeholder="搜索字段" className="pr-2 pl-8" value={search} onChange={(event) => setSearch(event.target.value)} />
            </div>
          </div>
          <div className="max-h-[min(16rem,38vh)] overflow-y-auto p-1.5">
            {matching.map((column) => (
              <label key={column.name} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-xs hover:bg-muted">
                <input type="checkbox" aria-label={`显示字段 ${column.name}`} className="size-3.5 shrink-0 accent-[var(--primary)]" checked={!hidden.has(column.name)} onChange={() => toggle(column.name)} />
                <span className="min-w-0 flex-1 truncate" title={column.name}>{column.name}</span>
                {column.primary_key && <span className="shrink-0 text-[10px] text-warning">PK</span>}
              </label>
            ))}
            {!matching.length && <p className="px-2 py-4 text-center text-xs text-muted-foreground">没有匹配的字段</p>}
          </div>
          <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-1.5">
            <span className="text-[11px] text-muted-foreground">已显示 {visible}/{columns.length}</span>
            <Button variant="ghost" size="sm" onClick={() => onChange(new Set())} disabled={visible === columns.length}>显示全部</Button>
          </div>
        </Dialog.Content>
      </div>
    </Dialog.Root>
  );
}

