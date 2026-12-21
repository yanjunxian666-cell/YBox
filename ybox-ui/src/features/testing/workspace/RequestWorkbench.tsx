import type { ClipboardEvent, FormEvent, RefObject } from "react";
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import {
  Bookmark, ChevronDown, ChevronLeft, ChevronRight, Clipboard, Code, Cookie, Copy, Download, Eraser, FileCode, FileText,
  FlaskConical, FolderOpen, History, LoaderCircle, Pencil, RotateCcw, Save, Send, Variable, X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/Button";
import { methods, type HttpMethod, type RequestDraft } from "@/features/testing/request/http-client";
import { RequestDetails, RequestStrip, ResponsePanel, methodColor } from "@/features/testing/request/RequestEditor";
import { RequestSplit } from "@/features/testing/request/RequestSplit";
import type { Outcome } from "@/features/testing/cases/test-cases";

const menuItemClass = "flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 outline-none focus:bg-muted data-[disabled]:pointer-events-none data-[disabled]:opacity-45";

export function RequestWorkbench({
  hidden,
  drafts,
  draft,
  loadingId,
  batchRunning,
  result,
  focusResponse,
  requestForm,
  urlInput,
  onOpen,
  onClose,
  onAdd,
  onSubmit,
  onUpdate,
  onPaste,
  onDownload,
  onReset,
  onClear,
  onImportRaw,
  onImportCurl,
  onExportCurl,
  onSave,
  onOpenCollection,
  onOpenCode,
  onOpenTest,
  onOpenCase,
  onDuplicate,
  onOpenHistory,
  onOpenCookies,
  onOpenVariables,
  onToggleFocus,
}: {
  hidden: boolean;
  drafts: RequestDraft[];
  draft: RequestDraft;
  loadingId: string | null;
  batchRunning: boolean;
  result?: Outcome;
  focusResponse: boolean;
  requestForm: RefObject<HTMLFormElement | null>;
  urlInput: RefObject<HTMLInputElement | null>;
  onOpen: (id: string) => void;
  onClose: (id: string) => void;
  onAdd: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onUpdate: (patch: Partial<RequestDraft>) => void;
  onPaste: (event: ClipboardEvent<HTMLInputElement>) => void;
  onDownload: () => void;
  onReset: () => void;
  onClear: () => void;
  onImportRaw: () => void;
  onImportCurl: () => void;
  onExportCurl: () => void;
  onSave: () => void;
  onOpenCollection: () => void;
  onOpenCode: () => void;
  onOpenTest: () => void;
  onOpenCase: () => void;
  onDuplicate: () => void;
  onOpenHistory: () => void;
  onOpenCookies: () => void;
  onOpenVariables: () => void;
  onToggleFocus: () => void;
}) {
  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", hidden && "hidden")}>
      <RequestStrip drafts={drafts} activeId={draft.id} loadingId={loadingId} onOpen={onOpen} onClose={onClose} onAdd={onAdd} />
      <form ref={requestForm} className="shrink-0 space-y-2 border-b border-border bg-panel px-3 py-2.5 @min-[800px]:px-4" onSubmit={onSubmit}>
        <div className="flex min-w-0 items-center gap-1.5">
          <Pencil className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            className="h-7 min-w-24 max-w-[28ch] flex-1 rounded-md border border-transparent bg-transparent px-1 text-[13px] font-semibold placeholder:text-muted-foreground hover:border-border focus:border-border focus:outline-none"
            aria-label="请求名称"
            value={draft.name}
            onChange={(event) => onUpdate({ name: event.target.value })}
            placeholder="未命名"
          />
        </div>
        <div className="flex min-w-0 items-stretch gap-2">
          <div className="flex min-w-0 flex-1 items-stretch rounded-lg border border-border bg-panel focus-within:border-border-strong">
            <Dropdown.Root>
              <Dropdown.Trigger asChild>
                <button
                  type="button"
                  aria-label="HTTP 方法"
                  className="flex w-[96px] shrink-0 items-center justify-between gap-1 self-stretch border-r border-border px-3 font-mono text-xs font-bold outline-none transition-colors hover:bg-muted/50 focus-visible:bg-muted/50"
                >
                  <span className={methodColor(draft.method)}>{draft.method}</span>
                  <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
                </button>
              </Dropdown.Trigger>
              <Dropdown.Portal>
                <Dropdown.Content align="start" sideOffset={4} className="z-40 min-w-32 rounded-lg border border-border bg-panel p-1 text-xs shadow-lg">
                  <Dropdown.RadioGroup value={draft.method} onValueChange={(value) => onUpdate({ method: value as HttpMethod })}>
                    {methods.map((method) => (
                      <Dropdown.RadioItem
                        key={method}
                        value={method}
                        className={cn("flex cursor-pointer items-center rounded-md px-2.5 py-2 font-mono font-bold outline-none data-[highlighted]:bg-muted", methodColor(method))}
                      >
                        {method}
                      </Dropdown.RadioItem>
                    ))}
                  </Dropdown.RadioGroup>
                </Dropdown.Content>
              </Dropdown.Portal>
            </Dropdown.Root>
            <div className="relative min-w-0 flex-1">
              <input
                ref={urlInput}
                aria-label="请求 URL"
                placeholder="输入请求 URL，或粘贴 cURL"
                spellCheck={false}
                className="h-9 w-full min-w-0 bg-transparent pr-8 pl-3 text-xs outline-none placeholder:text-muted-foreground"
                value={draft.url}
                onChange={(event) => onUpdate({ url: event.target.value })}
                onPaste={onPaste}
              />
              {draft.url && (
                <button
                  type="button"
                  aria-label="清空 URL"
                  title="清空 URL"
                  onClick={() => {
                    onUpdate({ url: "" });
                    urlInput.current?.focus();
                  }}
                  className="absolute top-1/2 right-2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <X className="size-3.5" />
                </button>
              )}
            </div>
          </div>
          <Button type="submit" variant="default" className="h-9 gap-1.5 px-3" aria-keyshortcuts="Control+Enter Meta+Enter" title="发送请求（Ctrl+Enter，地址栏按 Enter 也可发送）" disabled={Boolean(loadingId) || batchRunning || !draft.url.trim()}>
            {loadingId === draft.id ? <LoaderCircle className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
            {loadingId === draft.id ? "发送中…" : "发送"}
          </Button>
          <Dropdown.Root>
            <Dropdown.Trigger asChild><Button className="h-9" aria-label="更多请求操作">更多</Button></Dropdown.Trigger>
            <Dropdown.Portal>
              <Dropdown.Content align="end" sideOffset={5} className="z-40 min-w-48 rounded-lg border border-border bg-panel p-1 text-xs shadow-lg">
                <Dropdown.Item disabled={!result?.response} className={menuItemClass} onSelect={onDownload}>
                  <Download className="size-3.5" />下载响应
                </Dropdown.Item>
                <Dropdown.Item className={menuItemClass} onSelect={onReset}>
                  <RotateCcw className="size-3.5" />重置
                </Dropdown.Item>
                <Dropdown.Item className={menuItemClass} onSelect={onClear}>
                  <Eraser className="size-3.5" />清除
                </Dropdown.Item>
                <Dropdown.Separator className="-mx-1 my-1 h-px bg-border" />
                <Dropdown.Item className={menuItemClass} onSelect={onImportRaw}>
                  <FileText className="size-3.5" />导入报文
                </Dropdown.Item>
                <Dropdown.Item className={menuItemClass} onSelect={onImportCurl}>
                  <Clipboard className="size-3.5" />导入 cURL
                </Dropdown.Item>
                <Dropdown.Item disabled={!draft.url.trim()} className={menuItemClass} onSelect={onExportCurl}>
                  <FileCode className="size-3.5" />导出 cURL
                </Dropdown.Item>
                <Dropdown.Item disabled={!draft.url.trim()} className={menuItemClass} onSelect={onSave}>
                  <Bookmark className="size-3.5" />保存<span className="ml-auto pl-3 text-[10px] font-normal text-muted-foreground">Ctrl+S</span>
                </Dropdown.Item>
                <Dropdown.Item className={menuItemClass} onSelect={onOpenCollection}>
                  <FolderOpen className="size-3.5" />我的集合
                </Dropdown.Item>
                <Dropdown.Item disabled={!draft.url.trim()} className={menuItemClass} onSelect={onOpenCode}>
                  <Code className="size-3.5" />生成代码
                </Dropdown.Item>
                <Dropdown.Item className={menuItemClass} onSelect={onOpenTest}>
                  <FlaskConical className="size-3.5" />添加接口测试
                </Dropdown.Item>
                <Dropdown.Item disabled={!draft.url.trim()} className={menuItemClass} onSelect={onOpenCase}>
                  <Save className="size-3.5" />生成测试用例
                </Dropdown.Item>
                <Dropdown.Item className={menuItemClass} onSelect={onDuplicate}>
                  <Copy className="size-3.5" />复制到新标签
                </Dropdown.Item>
                <Dropdown.Separator className="-mx-1 my-1 h-px bg-border" />
                <Dropdown.Item className={menuItemClass} onSelect={onOpenHistory}>
                  <History className="size-3.5" />请求历史
                </Dropdown.Item>
                <Dropdown.Item className={menuItemClass} onSelect={onOpenCookies}>
                  <Cookie className="size-3.5" />管理 Cookie
                </Dropdown.Item>
                <Dropdown.Item className={menuItemClass} onSelect={onOpenVariables}>
                  <Variable className="size-3.5" />环境变量
                </Dropdown.Item>
              </Dropdown.Content>
            </Dropdown.Portal>
          </Dropdown.Root>
          <Button
            variant="ghost"
            size="icon"
            className="h-9 w-8 shrink-0"
            onClick={onToggleFocus}
            aria-pressed={focusResponse}
            aria-label={focusResponse ? "恢复请求与响应布局" : "专注响应"}
            title={focusResponse ? "恢复请求与响应布局" : "专注响应"}
          >
            {focusResponse ? <ChevronLeft className="size-4" /> : <ChevronRight className="size-4" />}
          </Button>
        </div>
      </form>
      <RequestSplit
        focusResponse={focusResponse}
        request={<RequestDetails key={draft.id} draft={draft} update={onUpdate} />}
        response={<ResponsePanel key={draft.id} method={draft.method} result={result?.response} error={result?.error} loading={loadingId === draft.id} />}
      />
    </div>
  );
}
