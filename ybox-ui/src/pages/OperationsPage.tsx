import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as Tabs from "@radix-ui/react-tabs";
import { useMutation } from "@tanstack/react-query";
import { Copy, Eye, Folder, MoreHorizontal, Pencil, Plug, Plus, Search, Server, SquareTerminal, Trash2, Unplug, X, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "../components/ui/Button";
import { ConfirmDialog } from "../components/ui/ConfirmDialog";
import { Input } from "../components/ui/Input";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { ServerEditor } from "@/features/operations/ServerEditor";
import {
  createProfile,
  protocols,
  serversChangedEvent,
  supportsFiles,
  type Profile,
  type Protocol,
} from "@/features/operations/profiles";
import { cn } from "../lib/utils";
import { ops, type RemoteMode } from "@/features/operations/operations-api";
import { readServers, writeServers } from "@/features/operations/saved-records";
import { reportFailure } from "@/features/operations/OperationsUi";
import {
  CertificateWorkspace,
  DeploymentWorkspace,
  DockerWorkspace,
  MonitorWorkspace,
  TunnelWorkspace,
} from "@/features/operations/OperationPanes";

import type { SessionTab } from "@/features/operations/EmbeddedTerminal";
const EmbeddedTerminal = lazy(() => import("@/features/operations/EmbeddedTerminal"));

const modules = [
  { id: "servers", label: "服务器" },
  { id: "docker", label: "Docker" },
  { id: "deploy", label: "网站部署" },
  { id: "monitor", label: "网页监控" },
  { id: "certificates", label: "SSL 证书" },
  { id: "tunnels", label: "内网穿透" },
] as const;

export type OperationsTab = (typeof modules)[number]["id"];

export interface OperationsServerCommand {
  id: number;
  serverId: string;
  action: "select" | "terminal";
}

export interface OperationsCreateCommand {
  id: number;
  protocol: Protocol;
}

export function OperationsPage({
  initialTab = "servers",
  visible = true,
  tab,
  onTabChange,
  serverCommand,
  createCommand,
}: {
  initialTab?: OperationsTab;
  visible?: boolean;
  tab?: OperationsTab;
  onTabChange?: (tab: OperationsTab) => void;
  serverCommand?: OperationsServerCommand;
  createCommand?: OperationsCreateCommand;
} = {}) {
  const [servers, setServers] = useState(readServers);
  const [selectedId, setSelectedId] = useState("");
  const [draft, setDraft] = useState<Profile | null>(null);
  useEffect(() => {
    const reload = () => setServers(readServers());
    window.addEventListener(serversChangedEvent, reload);
    return () => window.removeEventListener(serversChangedEvent, reload);
  }, []);
  const ssh = servers.filter((s) => s.protocol === "ssh");
  const updateServers = async (entries: Profile[], old?: string, next?: string) => {
    const stored = await writeServers(entries);
    if (!stored) {
      if (next && next !== old) await ops.forget(next).catch(reportFailure);
      throw new Error("服务器配置无法保存到本机。");
    }
    setServers(entries);
    if (old && old !== next) await ops.forget(old).catch(reportFailure);
  };
  const saveServer = async (next: Profile) => {
    const previous = servers.find((s) => s.id === next.id);
    await updateServers(
      previous ? servers.map((s) => (s.id === next.id ? next : s)) : [...servers, next],
      previous?.credential,
      next.credential,
    );
    setSelectedId(next.id);
    setDraft(null);
  };

  return (
    <Tabs.Root
      {...(tab
        ? { value: tab, onValueChange: (value) => onTabChange?.(value as OperationsTab) }
        : { defaultValue: initialTab })}
      className="flex h-full min-h-0 flex-col bg-panel"
      aria-label="运维"
    >
      <Tabs.List
        className="flex min-h-11 shrink-0 items-stretch gap-6 overflow-x-auto border-b border-border px-5"
        aria-label="运维功能"
      >
        {modules.map(({ id, label }) => (
          <Tabs.Trigger
            value={id}
            key={id}
            className="shrink-0 border-b-2 border-transparent px-1 text-xs text-muted-foreground hover:text-foreground data-[state=active]:border-foreground data-[state=active]:font-semibold data-[state=active]:text-foreground"
          >
            {label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      <Tabs.Content forceMount value="servers" className="hidden min-h-0 flex-1 data-[state=active]:flex">
        <ServerWorkspace
          servers={servers}
          selectedId={selectedId}
          onSelect={setSelectedId}
          onEdit={setDraft}
          focusCommand={serverCommand}
          createCommand={createCommand}
          onDelete={(endpoint) => {
            void updateServers(
              servers.filter(({ id }) => id !== endpoint.id),
              endpoint.credential,
            )
              .then(() => setSelectedId(""))
              .catch(reportFailure);
          }}
        />
      </Tabs.Content>
      <Tabs.Content value="docker" className="min-h-0 flex-1 overflow-auto">
        <DockerWorkspace />
      </Tabs.Content>
      <Tabs.Content value="deploy" className="min-h-0 flex-1 overflow-auto">
        <DeploymentWorkspace servers={ssh.filter(supportsFiles)} selectedId={selectedId} />
      </Tabs.Content>
      <Tabs.Content value="monitor" className="min-h-0 flex-1 overflow-auto">
        <MonitorWorkspace visible={visible} />
      </Tabs.Content>
      <Tabs.Content value="certificates" className="min-h-0 flex-1 overflow-auto">
        <CertificateWorkspace />
      </Tabs.Content>
      <Tabs.Content value="tunnels" className="min-h-0 flex-1 overflow-auto">
        <TunnelWorkspace servers={ssh} selectedId={selectedId} visible={visible} />
      </Tabs.Content>
      {draft && <ServerEditor draft={draft} onClose={() => setDraft(null)} onSave={saveServer} />}
    </Tabs.Root>
  );
}

function ServerWorkspace({
  servers,
  selectedId,
  onSelect,
  onEdit,
  onDelete,
  focusCommand,
  createCommand,
}: {
  servers: Profile[];
  selectedId: string;
  onSelect: (id: string) => void;
  onEdit: (endpoint: Profile) => void;
  onDelete: (endpoint: Profile) => void;
  focusCommand?: OperationsServerCommand;
  createCommand?: OperationsCreateCommand;
}) {
  const [filter, setFilter] = useState("");
  const [mode, setMode] = useState<RemoteMode>("terminal");
  const [sessions, setSessions] = useState<SessionTab[]>([]);
  const [active, activate] = useState("");
  const [record, setRecord] = useState(false);
  const [menu, setMenu] = useState<{ server: Profile; x: number; y: number } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Profile | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const term = filter.trim().toLowerCase();
  const visible = servers.filter((server) =>
    [server.name, server.host, server.username, server.note, protocols[server.protocol]].some((value) =>
      value.toLowerCase().includes(term),
    ),
  );
  const selected = servers.find((server) => server.id === selectedId);
  const selectedSessions = selected ? sessions.filter((item) => item.endpoint.id === selected.id) : [];
  const connectedCount = new Set(sessions.map((item) => item.endpoint.id)).size;
  const session = useMutation({
    mutationFn: (endpoint: Profile) => ops.openSession(endpoint, supportsFiles(endpoint) ? mode : "terminal"),
    onSuccess: () => toast.success("已启动系统客户端"),
    onError: reportFailure,
  });

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node)) return;
      setMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenu(null);
    };
    const close = () => setMenu(null);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", close);
    window.addEventListener("blur", close);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", close);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  const sessionsFor = (serverId: string) => sessions.filter((item) => item.endpoint.id === serverId);

  function openMenu(server: Profile, x: number, y: number) {
    onSelect(server.id);
    setMenu({
      server,
      x: Math.max(8, Math.min(x, window.innerWidth - 208)),
      y: Math.max(8, Math.min(y, window.innerHeight - 300)),
    });
  }

  async function copyText(value: string, success: string) {
    try {
      if (!navigator.clipboard) throw new Error("当前环境不支持剪贴板。");
      await navigator.clipboard.writeText(value);
      toast.success(success);
    } catch (error) {
      reportFailure(error);
    }
  }

  const start = (endpoint: Profile, requested = mode, recording = record, replace = "") => {
    if (endpoint.protocol === "rdp") {
      session.mutate(endpoint);
      return;
    }
    if (!replace && sessions.length >= 12) {
      toast.error("最多同时打开 12 个终端");
      return;
    }
    const next: SessionTab = {
      id: crypto.randomUUID(),
      endpoint,
      mode: supportsFiles(endpoint) ? requested : "terminal",
      record: recording,
    };
    setSessions((previous) =>
      replace ? previous.map((item) => (item.id === replace ? next : item)) : [...previous, next],
    );
    activate(next.id);
    setRecord(false);
  };

  const focusServersRef = useRef(servers);
  focusServersRef.current = servers;
  const focusCommandRef = useRef(focusCommand);
  focusCommandRef.current = focusCommand;
  const focusStartRef = useRef(start);
  focusStartRef.current = start;
  const focusSelectRef = useRef(onSelect);
  focusSelectRef.current = onSelect;
  const focusCommandId = focusCommand?.id;
  const createCommandId = createCommand?.id;
  const onEditRef = useRef(onEdit);
  onEditRef.current = onEdit;
  useEffect(() => {
    const command = focusCommandRef.current;
    if (!command) return;
    const target = focusServersRef.current.find((server) => server.id === command.serverId);
    if (!target) return;
    focusSelectRef.current(target.id);
    if (command.action === "terminal") {
      focusStartRef.current(target, "terminal", false);
    } else {
      activate("");
    }
  }, [focusCommandId]);
  useEffect(() => {
    if (!createCommand) return;
    onEditRef.current(createProfile(createCommand.protocol));
  }, [createCommand, createCommandId]);

  const close = (id: string) => {
    const rest = sessions.filter((item) => item.id !== id);
    setSessions(rest);
    if (active === id) {
      const next = rest.at(-1);
      activate(next?.id ?? "");
      if (next) onSelect(next.endpoint.id);
    }
  };
  const closeServerSessions = (serverId: string, notify = true) => {
    const closing = sessionsFor(serverId);
    if (!closing.length) return;
    const rest = sessions.filter((item) => item.endpoint.id !== serverId);
    setSessions(rest);
    if (closing.some((item) => item.id === active)) {
      const next = rest.at(-1);
      activate(next?.id ?? "");
      if (next) onSelect(next.endpoint.id);
    }
    if (notify) toast.success(`已关闭 ${closing.length} 个会话`);
  };
  function confirmDelete() {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target) return;
    closeServerSessions(target.id, false);
    onDelete(target);
    toast.success("已删除服务器连接");
  }
  return (
    <>
      <aside className="flex w-[210px] shrink-0 flex-col border-r border-border">
        <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-2.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-2 left-2 size-3 text-muted-foreground" />
            <Input
              className="h-7 pr-6 pl-6"
              aria-label="搜索服务器连接"
              placeholder="搜索连接"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            {filter && (
              <button
                type="button"
                aria-label="清空搜索"
                title="清空搜索"
                onClick={() => setFilter("")}
                className="absolute top-1/2 right-1 flex size-5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <X className="size-3" />
              </button>
            )}
          </div>
          <Menu.Root>
            <Menu.Trigger asChild>
              <Button size="sm" variant="ghost">
                <Plus className="size-3.5" />
                新建
              </Button>
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Content
                align="start"
                sideOffset={4}
                className="z-50 min-w-36 rounded-lg border border-border bg-panel p-1 text-xs shadow-lg"
              >
                {(Object.keys(protocols) as Protocol[]).map((key) => (
                  <Menu.Item
                    key={key}
                    className="cursor-pointer rounded-md px-3 py-2 outline-none data-[highlighted]:bg-muted"
                    onSelect={() => {
                      activate("");
                      setRecord(false);
                      onEdit(createProfile(key));
                    }}
                  >
                    {protocols[key]}
                  </Menu.Item>
                ))}
              </Menu.Content>
            </Menu.Portal>
          </Menu.Root>
        </div>
        <div className="flex shrink-0 items-center justify-between px-3 py-1.5 text-caption">
          <span className="font-semibold text-foreground">连接列表 · {servers.length}</span>
          <span className="text-muted-foreground">{connectedCount} 已连接</span>
        </div>
        <div className="min-h-0 flex-1 space-y-1 overflow-auto p-2">
          {!servers.length && (
            <button
              type="button"
              onClick={() => onEdit(createProfile("ssh"))}
              className="mt-6 w-full rounded-lg border border-dashed border-border bg-panel-subtle px-3 py-4 text-xs text-muted-foreground hover:text-foreground"
            >
              新建 SSH 连接
            </button>
          )}
          {servers.length > 0 && !visible.length && (
            <div className="flex flex-col items-center gap-2 py-6 text-xs text-muted-foreground">
              <span>没有匹配的连接</span>
              {filter && <Button size="sm" variant="secondary" onClick={() => setFilter("")}>清除搜索</Button>}
            </div>
          )}
          {visible.map((server) => {
            const serverSessions = sessionsFor(server.id);
            const connected = serverSessions.length > 0;
            return (
              <div
                key={server.id}
                className={cn(
                  "group flex items-center gap-0.5 rounded-lg border border-transparent pr-1 transition-colors hover:bg-muted/60",
                  selectedId === server.id && "border-border bg-muted/80",
                )}
              >
                <button
                  type="button"
                  onClick={() => {
                    if (selectedId !== server.id) setRecord(false);
                    onSelect(server.id);
                    activate("");
                  }}
                  onDoubleClick={() => start(server, mode, selectedId === server.id && record)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    openMenu(server, event.clientX, event.clientY);
                  }}
                  aria-pressed={selectedId === server.id}
                  title={`${server.name} · ${connected ? `已连接（${serverSessions.length} 个会话）` : "未连接"} · 双击打开`}
                  className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left"
                >
                  <span className="relative shrink-0">
                    <Server style={{ color: server.color || undefined }} className="size-4 text-muted-foreground" />
                    <span
                      aria-hidden="true"
                      className={cn(
                        "absolute -right-1 -bottom-1 size-2 rounded-full border border-panel",
                        connected ? "bg-success" : "bg-muted-foreground/40",
                      )}
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium">{server.name}</span>
                      {serverSessions.length > 0 && (
                        <span className="shrink-0 rounded bg-success-soft px-1 py-0.5 text-micro leading-none text-success">{serverSessions.length} 会话</span>
                      )}
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-[10px] text-muted-foreground">
                      {protocols[server.protocol]} · {server.host}
                      {server.protocol !== "serial" && ":" + server.port}
                    </span>
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`${server.name} 操作`}
                  title="连接操作"
                  onClick={(event) => {
                    event.stopPropagation();
                    const rect = event.currentTarget.getBoundingClientRect();
                    openMenu(server, rect.right - 196, rect.bottom + 4);
                  }}
                  className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-all hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                >
                  <MoreHorizontal className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        {!!sessions.length && (
          <div
            className="flex shrink-0 items-center overflow-x-auto border-b border-border bg-panel-subtle text-xs"
            aria-label="终端会话"
          >
            <button
              className={cn(
                "shrink-0 border-b-2 border-transparent px-4 py-3",
                !active && "border-primary bg-panel",
              )}
              onClick={() => activate("")}
            >
              连接详情
            </button>
            {sessions.map((item) => (
              <div
                key={item.id}
                className={cn(
                  "flex shrink-0 items-center gap-2 border-b-2 border-transparent pr-2",
                  active === item.id && "border-primary bg-panel",
                )}
              >
                <button
                  className="flex max-w-52 items-center gap-2 py-3 pl-3"
                  ref={(el) => {
                    if (el && item.id === active) el.scrollIntoView?.({ block: "nearest", inline: "nearest" });
                  }}
                  aria-pressed={item.id === active}
                  onClick={() => {
                    activate(item.id);
                    onSelect(item.endpoint.id);
                    setRecord(false);
                  }}
                >
                  {item.mode === "files" ? <Folder size={14} /> : <SquareTerminal size={14} />}
                  <span className="truncate">{item.endpoint.name}</span>
                </button>
                <button
                  aria-label={"关闭会话 " + item.endpoint.name}
                  className="rounded p-1 text-muted-foreground hover:bg-muted"
                  onClick={() => close(item.id)}
                >
                  <X size={13} />
                </button>
              </div>
            ))}
          </div>
        )}
        {sessions.map((item) => (
          <Suspense
            key={item.id}
            fallback={active === item.id ? <div className="p-5 text-xs">正在加载终端…</div> : null}
          >
            <EmbeddedTerminal
              tab={item}
              active={active === item.id}
              onRestart={() => {
                const server = servers.find((s) => s.id === item.endpoint.id);
                if (server) start(server, item.mode, false, item.id);
                else toast.error("连接已删除");
              }}
            />
          </Suspense>
        ))}
        {!active && (
          <>
            <div className="flex h-10 shrink-0 items-center justify-between gap-3 px-3">
              <span className="truncate text-xs text-muted-foreground">
                {selected ? selected.name : "选择服务器连接"}
              </span>
              {(!selected || supportsFiles(selected)) && (
                <div
                  className="flex overflow-hidden rounded-lg border border-border"
                  role="group"
                  aria-label="远程操作模式"
                >
                  {(
                    [
                      { value: "terminal", icon: SquareTerminal, label: "终端" },
                      { value: "files", icon: Folder, label: "文件" },
                    ] as const
                  ).map(({ value, label, icon: Icon }) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setMode(value)}
                      aria-pressed={mode === value}
                      className={cn(
                        "flex h-7 items-center gap-1.5 px-3 text-xs text-muted-foreground",
                        mode === value && "bg-primary text-primary-foreground",
                      )}
                    >
                      <Icon className="size-3.5" />
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="m-3 mt-2 flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto rounded-lg border border-dashed border-border p-5 text-center">
              {mode === "terminal" || (selected && !supportsFiles(selected)) ? (
                <SquareTerminal className="mb-4 size-10 text-muted-foreground/65" strokeWidth={1.25} />
              ) : (
                <Folder className="mb-4 size-10 text-muted-foreground/65" strokeWidth={1.25} />
              )}
              {selected ? (
                <>
                  <h2 className="text-sm font-semibold">{selected.name}</h2>
                  <p className="mt-1.5 max-w-full break-all font-mono text-xs text-muted-foreground">
                    {["ssh", "tunnel"].includes(selected.protocol) && selected.username + "@"}
                    {selected.host} · {selected.protocol === "serial" ? selected.baud + " baud" : selected.port}
                  </p>
                  <span
                    className={cn(
                      "mt-2 inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-micro",
                      selectedSessions.length ? "bg-success-soft text-success" : "bg-muted text-muted-foreground",
                    )}
                  >
                    <span className={cn("size-1.5 rounded-full", selectedSessions.length ? "bg-success" : "bg-muted-foreground/50")} />
                    {selectedSessions.length ? `已连接 · ${selectedSessions.length} 个会话` : "未连接"}
                  </span>
                  {selected.note && <p className="mt-2 max-w-full break-all text-xs">{selected.note}</p>}
                  {selected.expires && (
                    <p className="mt-2 text-xs text-muted-foreground">到期时间 {selected.expires}</p>
                  )}
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    <Button variant="default" disabled={session.isPending} onClick={() => start(selected)}>
                      {selected.protocol !== "ssh"
                        ? "启动 " + protocols[selected.protocol]
                        : mode === "terminal" || !supportsFiles(selected)
                          ? "打开 SSH 终端"
                          : "打开 SFTP 会话"}
                    </Button>
                    {selected.protocol !== "rdp" && (
                      <Button disabled={session.isPending} onClick={() => session.mutate(selected)}>
                        系统窗口打开
                      </Button>
                    )}
                    <Button onClick={() => onEdit(selected)}>编辑连接</Button>
                    <Button
                      title="复制服务器地址"
                      aria-label="复制服务器地址"
                      onClick={() => void copyText(serverEndpoint(selected), "已复制地址")}
                    >
                      <Copy className="size-4" />
                    </Button>
                    {selectedSessions.length > 0 && (
                      <Button onClick={() => closeServerSessions(selected.id)}>
                        <Unplug className="size-4" />关闭全部会话
                      </Button>
                    )}
                    <Button
                      variant="danger-ghost"
                      onClick={() => setDeleteTarget(selected)}
                      title="删除已保存的连接"
                      aria-label="删除已保存的连接"
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </div>
                  {selected.protocol !== "rdp" && (
                    <label className="mt-5 flex items-center gap-2 text-xs">
                      <input type="checkbox" checked={record} onChange={(e) => setRecord(e.target.checked)} />
                      录制本次内置终端输出
                    </label>
                  )}
                  {record && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      输出可能含敏感信息，将以明文写入本机 YBox 日志目录。
                    </p>
                  )}
                  <p className="mt-3 text-[11px] text-muted-foreground">
                    {selected.protocol === "tunnel"
                      ? "保持会话开启，断开或关闭标签即可停止转发。"
                      : "双击左侧连接也可启动客户端。"}
                  </p>
                </>
              ) : (
                <div>
                  <h2 className="mb-2 text-sm font-semibold">远程终端</h2>
                  <p className="text-xs text-muted-foreground">
                    {servers.length ? "点击左侧连接，开始远程操作" : "添加 SSH 连接后打开远程终端或 SFTP"}
                  </p>
                </div>
              )}
            </div>
          </>
        )}
      </div>
      {menu && createPortal(
        <div
          ref={menuRef}
          role="menu"
          aria-label={`${menu.server.name} 连接操作`}
          style={{ position: "fixed", left: menu.x, top: menu.y, zIndex: 90 }}
          className="min-w-44 rounded-xl border border-border bg-panel p-1 text-xs shadow-2xl"
        >
          <ServerMenuItem
            icon={Plug}
            label="打开连接"
            onClick={() => {
              const server = menu.server;
              setMenu(null);
              start(server, mode, selectedId === server.id && record);
            }}
          />
          <ServerMenuItem
            icon={Unplug}
            label="关闭连接"
            disabled={!sessionsFor(menu.server.id).length}
            onClick={() => {
              const server = menu.server;
              setMenu(null);
              closeServerSessions(server.id);
            }}
          />
          <div className="my-1 h-px bg-border" />
          <ServerMenuItem
            icon={Eye}
            label="查看"
            onClick={() => {
              const server = menu.server;
              setMenu(null);
              onSelect(server.id);
              activate("");
            }}
          />
          <ServerMenuItem
            icon={Pencil}
            label="编辑"
            onClick={() => {
              const server = menu.server;
              setMenu(null);
              onEdit(server);
            }}
          />
          <div className="my-1 h-px bg-border" />
          <ServerMenuItem
            icon={Copy}
            label="复制连接名"
            onClick={() => {
              const server = menu.server;
              setMenu(null);
              void copyText(server.name, "已复制连接名");
            }}
          />
          <ServerMenuItem
            icon={Copy}
            label="复制地址"
            onClick={() => {
              const server = menu.server;
              setMenu(null);
              void copyText(serverEndpoint(server), "已复制地址");
            }}
          />
          <div className="my-1 h-px bg-border" />
          <ServerMenuItem
            icon={Trash2}
            label="删除连接"
            danger
            onClick={() => {
              const server = menu.server;
              setMenu(null);
              setDeleteTarget(server);
            }}
          />
        </div>,
        document.body,
      )}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
        title="删除服务器连接"
        description={deleteTarget
          ? `确认删除「${deleteTarget.name}」（${serverEndpoint(deleteTarget)}）？${sessionsFor(deleteTarget.id).length ? `将同时关闭该连接的 ${sessionsFor(deleteTarget.id).length} 个会话，` : ""}已保存的凭据也会被清理。`
          : ""}
        confirmText="删除连接"
        onConfirm={confirmDelete}
      />
    </>
  );
}

function serverAddress(server: Profile) {
  if (server.protocol === "serial") return server.host;
  const host = server.host.includes(":") && !server.host.startsWith("[") ? `[${server.host}]` : server.host;
  return `${host}:${server.port}`;
}

function serverEndpoint(server: Profile) {
  if (["ssh", "tunnel"].includes(server.protocol) && server.username) return `${server.username}@${serverAddress(server)}`;
  return serverAddress(server);
}

function ServerMenuItem({ icon: Icon, label, danger, disabled, onClick }: {
  icon: LucideIcon;
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left outline-none transition-colors disabled:pointer-events-none disabled:opacity-40",
        danger ? "text-danger hover:bg-danger-soft" : "text-foreground hover:bg-muted",
      )}
    >
      <Icon className="size-3.5 shrink-0" />{label}
    </button>
  );
}
