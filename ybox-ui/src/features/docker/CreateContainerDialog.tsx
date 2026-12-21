import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LoaderCircle, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/Button";
import { Input, Select, Textarea } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { isTauri } from "@/services/tauri";
import { dockerApi, type DockerContainerRequest, type DockerImage } from "./docker-api";
import { ResourceLimitFields } from "./ResourceLimitFields";
import { emptyResourceLimits, parseResourceLimits, type ResourceLimitInput } from "./resource-limits";
import { errorText } from "./utils";

const restartOptions = [
  { value: "", label: "默认（不自动重启）" },
  { value: "always", label: "总是重启" },
  { value: "unless-stopped", label: "除非手动停止" },
  { value: "on-failure", label: "失败时重启" },
  { value: "no", label: "不重启" },
] as const;

function splitLines(value: string) {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function CreateContainerDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const native = isTauri();
  const queryClient = useQueryClient();
  const [image, setImage] = useState("");
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  const [ports, setPorts] = useState("");
  const [environment, setEnvironment] = useState("");
  const [volumes, setVolumes] = useState("");
  const [restart, setRestart] = useState("");
  const [composeProject, setComposeProject] = useState("");
  const [composeService, setComposeService] = useState("");
  const [autoRemove, setAutoRemove] = useState(false);
  const [limits, setLimits] = useState<ResourceLimitInput>(emptyResourceLimits);
  const [error, setError] = useState<string | null>(null);

  const images = useQuery({
    queryKey: ["docker", "images"],
    queryFn: dockerApi.images,
    retry: false,
    enabled: open && native,
  });

  useEffect(() => {
    if (!open) return;
    setImage("");
    setName("");
    setCommand("");
    setPorts("");
    setEnvironment("");
    setVolumes("");
    setRestart("");
    setComposeProject("");
    setComposeService("");
    setAutoRemove(false);
    setLimits(emptyResourceLimits);
    setError(null);
  }, [open]);

  const create = useMutation({
    mutationFn: (request: DockerContainerRequest) => dockerApi.create(request),
    onSuccess: (id) => {
      toast.success(`容器已创建：${id.slice(0, 12)}`);
      onOpenChange(false);
      void queryClient.invalidateQueries({ queryKey: ["docker"] });
      onCreated();
    },
    onError: (reason) => setError(errorText(reason)),
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    let parsed: ReturnType<typeof parseResourceLimits>;
    try {
      parsed = parseResourceLimits(limits);
    } catch (reason) {
      setError(errorText(reason));
      return;
    }
    create.mutate({
      image: image.trim(),
      name: name.trim() || null,
      command: splitLines(command),
      ports: splitLines(ports),
      environment: splitLines(environment),
      volumes: splitLines(volumes),
      restart: restart || null,
      composeProject: composeProject.trim() || null,
      composeService: composeService.trim() || null,
      autoRemove,
      nanoCpus: parsed.nanoCpus,
      cpuShares: parsed.cpuShares,
      memory: parsed.memory,
      memorySwap: parsed.memorySwap,
      pidsLimit: parsed.pidsLimit,
    });
  };

  const imageOptions = (images.data ?? []).filter((item: DockerImage) =>
    item.repoTags.some((tag) => tag && tag !== "<none>:<none>"),
  );

  return (
    <Modal
      open={open}
      onOpenChange={(next) => { if (!create.isPending) onOpenChange(next); }}
      title="新建容器"
      description="从本机镜像创建容器，可配置名称、启动命令、端口映射、环境变量、挂载、资源限制与重启策略。"
      className="max-w-[680px]"
      footer={
        <>
          <Button variant="ghost" disabled={create.isPending} onClick={() => onOpenChange(false)}>取消</Button>
          <Button type="submit" form="docker-create-form" variant="default" disabled={!native || create.isPending || !image.trim()}>
            {create.isPending ? <LoaderCircle className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
            {create.isPending ? "正在创建…" : "创建容器"}
          </Button>
        </>
      }
    >
      <form id="docker-create-form" onSubmit={submit} className="space-y-3 text-xs">
        <label className="block space-y-1.5">
          <span className="text-muted-foreground">镜像</span>
          {imageOptions.length ? (
            <Select
              aria-label="容器镜像"
              value={image}
              onChange={(event) => setImage(event.target.value)}
              className="w-full"
            >
              <option value="">请选择镜像</option>
              {imageOptions.flatMap((item) => item.repoTags
                .filter((tag) => tag && tag !== "<none>:<none>")
                .map((tag) => (
                  <option key={tag} value={tag}>{tag}</option>
                )))}
            </Select>
          ) : (
            <Input
              aria-label="容器镜像"
              value={image}
              onChange={(event) => setImage(event.target.value)}
              placeholder="nginx:latest"
              className="font-mono"
            />
          )}
        </label>

        <div className="grid gap-3 min-[560px]:grid-cols-2">
          <label className="block space-y-1.5">
            <span className="text-muted-foreground">容器名称（可选）</span>
            <Input
              aria-label="新容器名称"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="backend-web"
              className="font-mono"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-muted-foreground">重启策略</span>
            <Select
              aria-label="容器重启策略"
              value={restart}
              onChange={(event) => setRestart(event.target.value)}
              className="w-full"
            >
              {restartOptions.map((item) => (
                <option key={item.value} value={item.value}>{item.label}</option>
              ))}
            </Select>
          </label>
        </div>

        <label className="block space-y-1.5">
          <span className="text-muted-foreground">启动命令（可选，每行一个参数）</span>
          <Textarea
            aria-label="容器启动命令"
            value={command}
            onChange={(event) => setCommand(event.target.value)}
            placeholder={"nginx\ng-g\ndaemon off;"}
            rows={3}
            className="font-mono"
          />
        </label>

        <div className="grid gap-3 min-[560px]:grid-cols-2">
          <label className="block space-y-1.5">
            <span className="text-muted-foreground">端口映射（可选，每行一条）</span>
            <Textarea
              aria-label="容器端口映射"
              value={ports}
              onChange={(event) => setPorts(event.target.value)}
              placeholder={"8080:80\n127.0.0.1:9000:9000/tcp"}
              rows={3}
              className="font-mono"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-muted-foreground">环境变量（可选，每行一条）</span>
            <Textarea
              aria-label="容器环境变量"
              value={environment}
              onChange={(event) => setEnvironment(event.target.value)}
              placeholder={"NODE_ENV=production"}
              rows={3}
              className="font-mono"
            />
          </label>
        </div>

        <label className="block space-y-1.5">
          <span className="text-muted-foreground">挂载（可选，每行一条）</span>
          <Textarea
            aria-label="容器挂载"
            value={volumes}
            onChange={(event) => setVolumes(event.target.value)}
            placeholder={"/host/path:/container/path:ro"}
            rows={2}
            className="font-mono"
          />
        </label>

        <div className="space-y-1.5">
          <p className="text-muted-foreground">资源限制（可选，留空表示不限制）</p>
          <ResourceLimitFields value={limits} onChange={setLimits} disabled={create.isPending} />
          <p className="text-[11px] leading-5 text-muted-foreground">
            内存交换上限填写 -1 表示交换空间不限制；未填写时由 Docker 按默认策略设置。
          </p>
        </div>

        <div className="grid gap-3 min-[560px]:grid-cols-2">
          <label className="block space-y-1.5">
            <span className="text-muted-foreground">Compose 项目（可选）</span>
            <Input
              aria-label="Compose 项目名"
              value={composeProject}
              onChange={(event) => setComposeProject(event.target.value)}
              placeholder="backend"
              className="font-mono"
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-muted-foreground">Compose 服务（可选）</span>
            <Input
              aria-label="Compose 服务名"
              value={composeService}
              onChange={(event) => setComposeService(event.target.value)}
              placeholder="web"
              className="font-mono"
            />
          </label>
        </div>

        <label className="flex items-center gap-2 text-muted-foreground">
          <input
            type="checkbox"
            checked={autoRemove}
            onChange={(event) => setAutoRemove(event.target.checked)}
            disabled={create.isPending}
            className="size-3.5 accent-primary"
          />
          容器停止后自动删除
        </label>

        <p className="text-[11px] leading-5 text-muted-foreground">
          填写 Compose 项目与服务后，该容器会出现在「项目」视图中；新建容器只创建不启动，可在列表中执行启动。
        </p>

        {error && (
          <p role="alert" className="rounded-lg border border-danger/25 bg-danger-soft px-3 py-2 text-xs break-all text-danger">{error}</p>
        )}
      </form>
    </Modal>
  );
}
