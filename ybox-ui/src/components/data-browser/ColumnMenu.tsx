import { Columns3, Eye, EyeOff } from "lucide-react";
import { useState } from "react";
import type { ColumnInfo } from "../../types/domain";
import { Button } from "../ui/Button";

export function ColumnMenu({
  columns,
  hidden,
  onChange,
}: {
  columns: ColumnInfo[];
  hidden: Set<string>;
  onChange: (hidden: Set<string>) => void;
}) {
  const [open, setOpen] = useState(false);
  const toggle = (name: string) => {
    const next = new Set(hidden);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    onChange(next);
  };
  return (
    <div className="relative">
      <Button onClick={() => setOpen((value) => !value)}>
        <Columns3 className="h-3.5 w-3.5" /> 字段
        <span className="text-[10px] text-muted-foreground">{columns.length - hidden.size}/{columns.length}</span>
      </Button>
      {open && (
        <>
          <button className="fixed inset-0 z-20 cursor-default" aria-label="关闭字段菜单" onClick={() => setOpen(false)} />
          <div className="absolute right-0 top-9 z-30 max-h-80 w-56 overflow-y-auto rounded-lg border border-border bg-panel p-1.5 shadow-xl">
            {columns.map((column) => (
              <button
                key={column.name}
                className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-muted"
                onClick={() => toggle(column.name)}
              >
                {hidden.has(column.name) ? <EyeOff className="h-3.5 w-3.5 text-muted-foreground" /> : <Eye className="h-3.5 w-3.5 text-primary" />}
                <span className="min-w-0 flex-1 truncate">{column.name}</span>
                {column.primary_key && <span className="text-[9px] text-warning">PK</span>}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

