import type { DockerInspect, DockerUpdateRequest } from "./docker-api";

export const MEMORY_MB = 1024 * 1024;
export const NANO_CPUS_PER_CORE = 1_000_000_000;

export interface ResourceLimitInput {
  cpuCores: string;
  cpuShares: string;
  memoryMb: string;
  memorySwapMb: string;
  pidsLimit: string;
}

export const emptyResourceLimits: ResourceLimitInput = {
  cpuCores: "",
  cpuShares: "",
  memoryMb: "",
  memorySwapMb: "",
  pidsLimit: "",
};

export interface ParsedResourceLimits {
  nanoCpus: number | null;
  cpuShares: number | null;
  memory: number | null;
  memorySwap: number | null;
  pidsLimit: number | null;
}

function formatInputNumber(value: number) {
  return String(Number(value.toFixed(2)));
}

export function currentCpuCores(inspect: Pick<DockerInspect, "cpuQuota" | "cpuPeriod" | "nanoCpus">) {
  if (inspect.cpuQuota && inspect.cpuPeriod) return inspect.cpuQuota / inspect.cpuPeriod;
  if (inspect.nanoCpus) return inspect.nanoCpus / NANO_CPUS_PER_CORE;
  return null;
}

export function resourceLimitsFromInspect(inspect: DockerInspect): ResourceLimitInput {
  const cores = currentCpuCores(inspect);
  return {
    cpuCores: cores === null ? "" : formatInputNumber(cores),
    cpuShares: inspect.cpuShares ? String(inspect.cpuShares) : "",
    memoryMb: inspect.memoryLimit ? formatInputNumber(inspect.memoryLimit / MEMORY_MB) : "",
    memorySwapMb: inspect.memorySwap && inspect.memorySwap > 0
      ? formatInputNumber(inspect.memorySwap / MEMORY_MB)
      : "",
    pidsLimit: inspect.pidsLimit ? String(inspect.pidsLimit) : "",
  };
}

export function parseResourceLimits(input: ResourceLimitInput): ParsedResourceLimits {
  let nanoCpus: number | null = null;
  const coresRaw = input.cpuCores.trim();
  if (coresRaw) {
    const cores = Number(coresRaw);
    if (!Number.isFinite(cores)) throw new Error("CPU 限制需为数字");
    if (cores < 0.01 || cores > 1000) throw new Error("CPU 限制需在 0.01 至 1000 核之间");
    nanoCpus = Math.round(cores * NANO_CPUS_PER_CORE);
  }

  let cpuShares: number | null = null;
  const sharesRaw = input.cpuShares.trim();
  if (sharesRaw) {
    const shares = Number(sharesRaw);
    if (!Number.isInteger(shares)) throw new Error("CPU 权重需为整数");
    if (shares < 1 || shares > 262144) throw new Error("CPU 权重需在 1 至 262144 之间");
    cpuShares = shares;
  }

  let memory: number | null = null;
  const memoryRaw = input.memoryMb.trim();
  if (memoryRaw) {
    const mb = Number(memoryRaw);
    if (!Number.isFinite(mb)) throw new Error("内存限制需为数字");
    if (mb < 6) throw new Error("内存限制不能小于 6 MB");
    memory = Math.round(mb * MEMORY_MB);
  }

  let memorySwap: number | null = null;
  const swapRaw = input.memorySwapMb.trim();
  if (swapRaw) {
    if (memory === null) throw new Error("设置内存交换上限前需要先设置内存限制");
    const mb = Number(swapRaw);
    if (!Number.isFinite(mb)) throw new Error("内存交换上限需为数字");
    if (mb === -1) {
      memorySwap = -1;
    } else {
      if (mb <= 0) throw new Error("内存交换上限需为正数或 -1（不限制）");
      const bytes = Math.round(mb * MEMORY_MB);
      if (bytes < memory) throw new Error("内存交换上限不能小于内存限制");
      memorySwap = bytes;
    }
  }

  let pidsLimit: number | null = null;
  const pidsRaw = input.pidsLimit.trim();
  if (pidsRaw) {
    const pids = Number(pidsRaw);
    if (!Number.isInteger(pids) || pids < 1) throw new Error("PID 限制需为正整数");
    pidsLimit = pids;
  }

  return { nanoCpus, cpuShares, memory, memorySwap, pidsLimit };
}

export function buildResourceUpdateRequest(
  inspect: DockerInspect,
  input: ResourceLimitInput,
): DockerUpdateRequest {
  const normalized = input.memoryMb.trim() === "" ? { ...input, memorySwapMb: "" } : input;
  const parsed = parseResourceLimits(normalized);
  const request: DockerUpdateRequest = {};

  const currentNano = Math.round((currentCpuCores(inspect) ?? 0) * NANO_CPUS_PER_CORE);
  const targetNano = parsed.nanoCpus ?? 0;
  if (targetNano !== currentNano) request.nanoCpus = targetNano;

  const currentShares = inspect.cpuShares ?? 0;
  const targetShares = parsed.cpuShares ?? 0;
  if (targetShares !== currentShares) {
    if (targetShares === 0) {
      throw new Error("Docker 引擎不支持解除 CPU 权重，请填写 1 至 262144 之间的权重值");
    }
    request.cpuShares = targetShares;
  }

  const currentMemory = inspect.memoryLimit ?? 0;
  const currentSwap = inspect.memorySwap && inspect.memorySwap > 0 ? inspect.memorySwap : -1;
  const targetMemory = parsed.memory ?? 0;
  const targetSwap = parsed.memorySwap ?? -1;
  if (targetMemory === 0) {
    if (currentMemory > 0) request.memory = 0;
  } else if (targetMemory !== currentMemory) {
    request.memory = targetMemory;
    request.memorySwap = targetSwap;
  } else if (targetSwap !== currentSwap) {
    request.memorySwap = targetSwap;
  }

  const currentPids = inspect.pidsLimit ?? 0;
  const targetPids = parsed.pidsLimit ?? 0;
  if (targetPids !== currentPids) request.pidsLimit = targetPids;

  return request;
}
