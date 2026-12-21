import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Input";
import {
  assertionTypes, newAssertion, operatorLabels,
  type Assertion, type AssertionType, type ValueOperator,
} from "./assertions";

export function AssertionEditor({ assertions, onChange }: {
  assertions: Assertion[];
  onChange: (assertions: Assertion[]) => void;
}) {
  const [newType, setNewType] = useState<AssertionType>("json");

  const patch = (id: string, update: Partial<Assertion>) => {
    onChange(assertions.map((item) => item.id === id ? { ...item, ...update } as Assertion : item));
  };

  return (
    <div className="space-y-2" aria-label="断言列表">
      {assertions.map((assertion) => (
        <div key={assertion.id} className="rounded-lg border border-border p-2">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="checkbox"
              aria-label="启用断言"
              checked={assertion.enabled}
              onChange={(event) => patch(assertion.id, { enabled: event.target.checked })}
            />
            <Select
              aria-label="断言类型"
              value={assertion.type}
              onChange={(event) => {
                const next = newAssertion(event.target.value as AssertionType);
                onChange(assertions.map((item) => item.id === assertion.id ? { ...next, id: item.id } : item));
              }}
              className="h-7 w-28 shrink-0"
            >
              {assertionTypes.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
            </Select>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {assertion.type === "status" && (
                <>
                  <Input type="number" min={100} max={599} aria-label="状态码最小值" placeholder="最小" className="h-7 w-20" value={assertion.min} onChange={(event) => patch(assertion.id, { min: event.target.value })} />
                  <span className="text-xs text-muted-foreground">至</span>
                  <Input type="number" min={100} max={599} aria-label="状态码最大值" placeholder="最大" className="h-7 w-20" value={assertion.max} onChange={(event) => patch(assertion.id, { max: event.target.value })} />
                </>
              )}
              {assertion.type === "header" && (
                <>
                  <Input aria-label="响应头名称" placeholder="响应头名称" className="h-7 w-32" value={assertion.name} onChange={(event) => patch(assertion.id, { name: event.target.value })} />
                  <Select aria-label="响应头运算符" className="h-7 w-20 shrink-0" value={assertion.operator} onChange={(event) => patch(assertion.id, { operator: event.target.value as ValueOperator })}>
                    {Object.entries(operatorLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </Select>
                  <Input aria-label="响应头期望值" placeholder="期望值" className="h-7 min-w-28 flex-1" disabled={assertion.operator === "exists"} value={assertion.value} onChange={(event) => patch(assertion.id, { value: event.target.value })} />
                </>
              )}
              {assertion.type === "json" && (
                <>
                  <Input aria-label="JSON 路径" placeholder="$.data.id" className="h-7 min-w-32 flex-1 font-mono" value={assertion.path} onChange={(event) => patch(assertion.id, { path: event.target.value })} />
                  <Select aria-label="JSON 运算符" className="h-7 w-20 shrink-0" value={assertion.operator} onChange={(event) => patch(assertion.id, { operator: event.target.value as ValueOperator })}>
                    {Object.entries(operatorLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </Select>
                  <Input aria-label="JSON 期望值" placeholder="期望值" className="h-7 min-w-24 flex-1" disabled={assertion.operator === "exists"} value={assertion.value} onChange={(event) => patch(assertion.id, { value: event.target.value })} />
                </>
              )}
              {assertion.type === "regex" && (
                <>
                  <Select aria-label="正则匹配目标" className="h-7 w-24 shrink-0" value={assertion.target} onChange={(event) => patch(assertion.id, { target: event.target.value as "body" | "headers" })}>
                    <option value="body">响应体</option>
                    <option value="headers">响应头</option>
                  </Select>
                  <Input aria-label="正则表达式" placeholder="正则表达式" className="h-7 min-w-32 flex-1 font-mono" value={assertion.pattern} onChange={(event) => patch(assertion.id, { pattern: event.target.value })} />
                </>
              )}
              {assertion.type === "text" && (
                <Input aria-label="响应包含文本" placeholder="响应包含的文本" className="h-7 min-w-32 flex-1" value={assertion.value} onChange={(event) => patch(assertion.id, { value: event.target.value })} />
              )}
              {assertion.type === "duration" && (
                <>
                  <Input type="number" min={1} aria-label="最大响应时间" placeholder="毫秒" className="h-7 w-28" value={assertion.maxMs} onChange={(event) => patch(assertion.id, { maxMs: event.target.value })} />
                  <span className="text-xs text-muted-foreground">毫秒内</span>
                </>
              )}
              {assertion.type === "size" && (
                <>
                  <Input type="number" min={1} aria-label="最大响应大小" placeholder="字节" className="h-7 w-28" value={assertion.maxBytes} onChange={(event) => patch(assertion.id, { maxBytes: event.target.value })} />
                  <span className="text-xs text-muted-foreground">字节内</span>
                </>
              )}
            </div>
            <Button variant="danger-ghost" size="icon-sm" aria-label="删除断言" title="删除断言" onClick={() => onChange(assertions.filter((item) => item.id !== assertion.id))}>
              <Trash2 className="size-3.5" />
            </Button>
          </div>
        </div>
      ))}
      <div className="flex items-center gap-2">
        <Select aria-label="新增断言类型" className="h-7 w-28" value={newType} onChange={(event) => setNewType(event.target.value as AssertionType)}>
          {assertionTypes.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}
        </Select>
        <Button size="sm" variant="secondary" onClick={() => onChange([...assertions, newAssertion(newType)])}>
          <Plus className="size-3.5" />添加断言
        </Button>
      </div>
    </div>
  );
}
