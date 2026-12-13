import { useState } from "react";
import { Copy, Eraser, Wrench } from "lucide-react";
import { toast } from "sonner";
import { cn } from "../lib/utils";
import { Button } from "../components/ui/Button";
import { Textarea } from "../components/ui/Input";

type Operation = { label: string; run: (input: string) => string | Promise<string> };

async function sha256(input: string) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function encodeBase64(input: string) {
  const bytes = new TextEncoder().encode(input);
  const chunks: string[] = [];
  for (let start = 0; start < bytes.length; start += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(start, start + 8192)));
  }
  return btoa(chunks.join(""));
}

function timestampToDate(input: string) {
  const value = input.trim();
  if (!/^-?\d+$/.test(value)) throw new Error("请输入整数时间戳");
  const seconds = value.replace(/^-/, "").length <= 10;
  return new Date(Number(value) * (seconds ? 1000 : 1)).toISOString();
}

const toolOptions: { label: string; placeholder: string; operations: Operation[] }[] = [
  { label: "JSON", placeholder: '{"name":"YBox","ready":true}', operations: [
    { label: "格式化", run: (input) => JSON.stringify(JSON.parse(input), null, 2) },
    { label: "压缩", run: (input) => JSON.stringify(JSON.parse(input)) },
  ] },
  { label: "Base64", placeholder: "输入文本或 Base64", operations: [
    { label: "编码", run: encodeBase64 },
    { label: "解码", run: (input) => new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(atob(input), (character) => character.charCodeAt(0))) },
  ] },
  { label: "URL 编码", placeholder: "输入 URL 参数或已编码的参数", operations: [
    { label: "编码", run: encodeURIComponent },
    { label: "解码", run: decodeURIComponent },
  ] },
  { label: "时间戳", placeholder: "秒级或毫秒级时间戳，或带时区的 ISO 时间", operations: [
    { label: "转 UTC 时间", run: timestampToDate },
    { label: "转毫秒时间戳", run: (input) => {
      const timestamp = Date.parse(input);
      if (!Number.isFinite(timestamp)) throw new Error("请输入有效日期时间");
      return String(timestamp);
    } },
    { label: "当前时间", run: () => String(Date.now()) },
  ] },
  { label: "SHA-256", placeholder: "输入需要计算摘要的文本", operations: [{ label: "计算摘要", run: sha256 }] },
  { label: "UUID", placeholder: "UUID v4 使用本机安全随机数", operations: [{ label: "生成 UUID", run: () => crypto.randomUUID() }] },
];

export function ToolboxPage() {
  const [active, setActive] = useState(0);
  const [input, setInput] = useState("");
  const [output, setOutput] = useState<string | null>(null);
  const [error, setError] = useState("");
  const tool = toolOptions[active];

  const clear = () => { setInput(""); setOutput(null); setError(""); };

  const run = async (operation: Operation) => {
    setError("");
    try {
      setOutput(await operation.run(input));
    } catch (reason) {
      setOutput(null);
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <nav aria-label="工具选择" className="flex h-11 shrink-0 items-stretch gap-4 overflow-x-auto border-b border-border px-4">
        {toolOptions.map(({ label }, index) => (
          <button type="button" key={label} onClick={() => { setActive(index); clear(); }} aria-current={active === index ? "page" : undefined} className={cn(
            "shrink-0 border-b-2 border-transparent px-1 text-xs text-muted-foreground hover:text-foreground",
            active === index && "border-primary font-semibold text-foreground",
          )}>{label}</button>
        ))}
      </nav>
      <header className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-3">
        <h1 className="mr-auto flex items-center gap-2 text-sm font-semibold"><Wrench className="size-4 text-muted-foreground" />{tool.label}</h1>
        {tool.operations.map((operation, index) => <Button key={operation.label} variant={index === 0 ? "default" : "secondary"} onClick={() => void run(operation)}>{operation.label}</Button>)}
        <Button variant="ghost" size="icon" aria-label="清空输入和结果" title="清空" onClick={clear}><Eraser className="size-4" /></Button>
      </header>
      {error && <p role="alert" className="border-b border-danger/20 bg-danger-soft px-4 py-2 text-xs text-danger">{error}</p>}
      <div className="grid min-h-0 flex-1 grid-cols-2 divide-x divide-border">
        <label className="flex min-w-0 flex-col gap-2 p-4 text-xs font-medium">
          输入
          <Textarea value={input} readOnly={tool.label === "UUID"} onChange={(event) => setInput(event.target.value)} className="min-h-0 flex-1 resize-none font-mono" maxLength={1_048_576} placeholder={tool.placeholder} spellCheck={false} />
        </label>
        <div className="flex min-w-0 flex-col gap-2 p-4">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="toolbox-output" className="text-xs font-medium">结果</label>
            <Button variant="ghost" size="sm" disabled={output === null} onClick={() => {
              void navigator.clipboard.writeText(output ?? "").then(() => toast.success("已复制结果"), () => toast.error("无法访问剪贴板"));
            }}><Copy className="size-3.5" />复制</Button>
          </div>
          <Textarea id="toolbox-output" value={output ?? ""} className="min-h-0 flex-1 resize-none font-mono" readOnly spellCheck={false} />
        </div>
      </div>
    </div>
  );
}
