import { errorMessage } from "@/lib/utils";
import { useEffect, useRef, useState } from "react";
import { Check, Copy, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import {
  addressCountries,
  addressData,
  formatProfileText,
  generateAddressProfile,
  profileFields,
  regenerateProfileSection,
  type AddressCountry,
} from "./address-generator";

export function AddressGeneratorTool() {
  const [country, setCountry] = useState<AddressCountry>("US");
  const [profile, setProfile] = useState(() => generateAddressProfile("US"));
  const [copied, setCopied] = useState<string | null>(null);
  const copyTimer = useRef<number | null>(null);
  const groups = profileFields(profile);
  const data = addressData[profile.country];

  useEffect(() => () => {
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
  }, []);

  function regenerate(next: AddressCountry = country) {
    setProfile(generateAddressProfile(next));
  }

  function selectCountry(next: AddressCountry) {
    setCountry(next);
    regenerate(next);
  }

  function regenerateSection(section: "identity" | "address") {
    setProfile((current) => regenerateProfileSection(current, section));
  }

  async function copy(value: string, label: string, key: string) {
    try {
      if (!navigator.clipboard) throw new Error("当前环境不支持剪贴板。");
      await navigator.clipboard.writeText(value);
      toast.success(`已复制${label}`);
      setCopied(key);
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(null), 1500);
    } catch (error) {
      toast.error("复制失败", { description: errorMessage(error) });
    }
  }

  const sections = [
    { id: "identity" as const, title: "基本资料", fields: groups.identity },
    { id: "address" as const, title: "地址", fields: groups.address },
  ];

  return (
    <div className="h-full min-h-0 overflow-y-auto bg-background">
      <div className="mx-auto w-full max-w-[1120px] space-y-4 px-5 py-6 sm:px-7">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">地址生成器</h2>
          <p className="mt-2 rounded-lg border border-border bg-panel-subtle px-3.5 py-2.5 text-xs leading-5 text-muted-foreground">
            该地址生成器的目的只是为了大家学习，学习各国的地址格式，了解地名和街道的名称，请不要用于非法用途。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="国家/地区"
            value={country}
            onChange={(event) => selectCountry(event.target.value as AddressCountry)}
            className="h-9 min-w-40 rounded-lg border border-border bg-panel px-3 text-xs text-foreground shadow-xs outline-none transition-colors hover:border-border-strong focus:border-primary/60 focus:ring-2 focus:ring-primary/15"
          >
            {addressCountries.map((code) => (
              <option key={code} value={code}>{addressData[code].label}</option>
            ))}
          </select>
          <Button variant="default" className="h-9" onClick={() => regenerate()}>
            <RefreshCw className="size-3.5" />随机
          </Button>
          <Button variant="secondary" className="h-9" onClick={() => void copy(formatProfileText(profile), "全部信息", "all")}>
            {copied === "all" ? <Check className="size-3.5 text-success" /> : <Copy className="size-3.5" />}
            {copied === "all" ? "已复制全部" : "复制全部"}
          </Button>
          <span className="ml-auto hidden text-caption text-muted-foreground sm:inline">所有数据均在本机随机生成，不会上传</span>
        </div>

        <p className="rounded-lg border border-border bg-panel px-3.5 py-2 text-caption leading-5 text-muted-foreground">
          <span className="font-medium text-foreground">{data.label}格式：</span>{data.formatHint}
        </p>

        <div className="grid gap-4 md:grid-cols-2">
          {sections.map(({ id, title, fields }) => (
            <section key={id} aria-label={title} className="overflow-hidden rounded-2xl border border-border bg-panel shadow-xs">
              <div className="flex items-center justify-between gap-2 border-b border-border bg-panel-subtle px-4 py-2.5">
                <h3 className="text-xs font-semibold">{title}</h3>
                <button
                  type="button"
                  aria-label={`重新生成${title}`}
                  title={`只重新生成${title}`}
                  onClick={() => regenerateSection(id)}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-caption text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <RefreshCw className="size-3" />换一组
                </button>
              </div>
              <dl className="divide-y divide-border">
                {fields.map(({ key, label, value }) => (
                  <div key={key} className="flex items-center gap-3 px-4 py-3 text-xs">
                    <dt className="w-20 shrink-0 text-muted-foreground">{label}</dt>
                    <dd className="min-w-0 flex-1 break-all font-medium text-foreground">{value}</dd>
                    <button
                      type="button"
                      aria-label={`复制${label}`}
                      title={`复制${label}`}
                      onClick={() => void copy(value, label, `${id}:${key}`)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-caption text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      {copied === `${id}:${key}` ? <Check className="size-3 text-success" /> : <Copy className="size-3" />}
                      {copied === `${id}:${key}` ? "已复制" : "复制"}
                    </button>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
