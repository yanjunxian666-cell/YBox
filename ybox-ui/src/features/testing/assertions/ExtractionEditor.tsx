import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Input";
import { extractionTypes, newExtraction, type Extraction, type ExtractionType } from "./extractions";

export function ExtractionEditor({ extractions, onChange }: {
  extractions: Extraction[];
  onChange: (extractions: Extraction[]) => void;
}) {
  const [newType, setNewType] = useState<ExtractionType>("json");

  const patch = (id: string, update: Partial<Extraction>) => {
    onChange(extractions.map((item) => item.id === id ? { ...item, ...update } as Extraction : item));
  };

  return (
    <div className="space-y-2" aria-label="变量提取列表">
      {extractions.map((item) => (
        <div key={item.id} className="rounded-lg border border-border p-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="checkbox"
              aria-label="启用提取"
              checked={item.enabled}
              onChange={(event) => patch(item.id, { enabled: event.target.checked })}
            />
            <Select
              aria-label="提取类型"
              value={item.type}
              onChange={(event) => {
                const next = newExtraction(event.target.value as ExtractionType);
                onChange(extractions.map((entry) => entry.id === item.id ? { ...next, id: entry.id } : entry));
              }}
              className="h-7 w-24 shrink-0"
            >
              {extractionTypes.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </Select>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {item.type === "json" && (
                <Input aria-label="JSON 提取路径" placeholder="$.data.id" className="h-7 min-w-32 flex-1 font-mono" value={item.path} onChange={(event) => patch(item.id, { path: event.target.value })} />
              )}
              {item.type === "regex" && (
                <Input aria-label="正则提取表达式" placeholder="正则表达式（取第 1 个捕获组）" className="h-7 min-w-32 flex-1 font-mono" value={item.pattern} onChange={(event) => patch(item.id, { pattern: event.target.value })} />
              )}
              {item.type === "header" && (
                <Input aria-label="提取响应头名称" placeholder="响应头名称" className="h-7 min-w-28 flex-1" value={item.name} onChange={(event) => patch(item.id, { name: event.target.value })} />
              )}
              <span className="text-xs text-muted-foreground">写入变量</span>
              <Input aria-label="提取变量名" placeholder="变量名" className="h-7 w-28" value={item.variable} onChange={(event) => patch(item.id, { variable: event.target.value })} />
            </div>
            <Button variant="danger-ghost" size="icon-sm" aria-label="删除提取" title="删除提取" onClick={() => onChange(extractions.filter((entry) => entry.id !== item.id))}>
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        </div>
      ))}
      <div className="flex items-center gap-2">
        <Select aria-label="新增提取类型" className="h-7 w-24" value={newType} onChange={(event) => setNewType(event.target.value as ExtractionType)}>
          {extractionTypes.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </Select>
        <Button size="sm" variant="secondary" onClick={() => onChange([...extractions, newExtraction(newType)])}>
          <Plus className="size-3.5" />添加变量提取
        </Button>
      </div>
    </div>
  );
}
