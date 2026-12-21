import { Input } from "@/components/ui/Input";
import type { ResourceLimitInput } from "./resource-limits";

const fields: Array<{
  key: keyof ResourceLimitInput;
  label: string;
  ariaLabel: string;
  placeholder: string;
}> = [
  { key: "cpuCores", label: "CPU 限制（核）", ariaLabel: "CPU 限制（核）", placeholder: "不限制，例如 1.5" },
  { key: "cpuShares", label: "CPU 权重", ariaLabel: "CPU 权重", placeholder: "1-262144，例如 512" },
  { key: "memoryMb", label: "内存限制（MB）", ariaLabel: "内存限制（MB）", placeholder: "不限制，例如 512" },
  { key: "memorySwapMb", label: "内存交换上限（MB）", ariaLabel: "内存交换上限（MB）", placeholder: "-1 表示不限制" },
  { key: "pidsLimit", label: "PID 限制", ariaLabel: "PID 限制", placeholder: "不限制，例如 256" },
];

export function ResourceLimitFields({
  value,
  onChange,
  disabled,
}: {
  value: ResourceLimitInput;
  onChange: (next: ResourceLimitInput) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid gap-3 min-[560px]:grid-cols-2">
      {fields.map((field) => (
        <label key={field.key} className="block space-y-1.5">
          <span className="text-muted-foreground">{field.label}</span>
          <Input
            aria-label={field.ariaLabel}
            inputMode="decimal"
            value={value[field.key]}
            onChange={(event) => onChange({ ...value, [field.key]: event.target.value })}
            placeholder={field.placeholder}
            disabled={disabled}
            className="font-mono"
          />
        </label>
      ))}
    </div>
  );
}
