import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "@/services/tauri";

export interface SectionStoreConfig<Section extends string> {
  keys: Record<Section, string>;
  getCommand: string;
  saveCommand: string;
  /** 后端某分区数据无效时忽略它，走本地迁移分支。 */
  validSection?: (section: Section, value: unknown) => boolean;
  /** 自定义本地读取（水合前/无后端时），用于需要合并分散键的分区。 */
  readLocalHydration?: (section: Section, readLocal: (section: Section) => unknown) => unknown;
  /** 写入或后端水合后的额外镜像。 */
  mirror?: (section: Section, data: unknown) => void;
}

export interface SectionStore<Section extends string> {
  read<T>(section: Section, fallback: T): T;
  write(section: Section, data: unknown): Promise<boolean>;
  hydrate(): Promise<void>;
  resetForTests(): void;
  isHydrated(): boolean;
  peek(section: Section): unknown;
  readLocal(section: Section): unknown | undefined;
}

function runningInTauri() {
  try {
    return isTauri();
  } catch {
    return false;
  }
}

/**
 * 带 localStorage 镜像和串行后端写入的 JSON 分区存储。
 * 读取优先使用内存，水合前回退到 localStorage；写入同时更新内存、镜像和后端。
 */
export function createSectionStore<Section extends string>(
  config: SectionStoreConfig<Section>,
): SectionStore<Section> {
  const sections = Object.keys(config.keys) as Section[];
  const memory = new Map<Section, unknown>();
  const pendingWrites: Partial<Record<Section, Promise<boolean>>> = {};
  let hydrated = false;

  const readLocal = (section: Section): unknown | undefined => {
    try {
      const raw = localStorage.getItem(config.keys[section]);
      if (raw === null) return undefined;
      return JSON.parse(raw) as unknown;
    } catch {
      return undefined;
    }
  };

  const writeLocal = (section: Section, data: unknown) => {
    try {
      localStorage.setItem(config.keys[section], JSON.stringify(data));
    } catch {
      // localStorage 仅作为镜像缓存，配额不足时仍可从内存与后端读取。
    }
  };

  const queueBackendWrite = (section: Section, data: unknown): Promise<boolean> => {
    const run = () => invoke(config.saveCommand, { section, data }).then(() => true).catch(() => false);
    const previous = pendingWrites[section];
    if (!previous) {
      const current = run();
      pendingWrites[section] = current;
      void current.finally(() => {
        if (pendingWrites[section] === current) delete pendingWrites[section];
      });
      return current;
    }
    const next = previous.then(run, run);
    pendingWrites[section] = next;
    void next.finally(() => {
      if (pendingWrites[section] === next) delete pendingWrites[section];
    });
    return next;
  };

  const localValue = (section: Section): unknown => (
    config.readLocalHydration
      ? config.readLocalHydration(section, readLocal)
      : readLocal(section)
  );

  let listening = false;
  const listenForExternalWrites = () => {
    if (listening || typeof window === "undefined") return;
    listening = true;
    window.addEventListener("storage", (event) => {
      if (!hydrated || event.key === null) return;
      for (const section of sections) {
        if (event.key !== config.keys[section]) continue;
        if (event.newValue === null) {
          memory.delete(section);
          return;
        }
        try {
          memory.set(section, JSON.parse(event.newValue));
        } catch {
          // 忽略其他窗口写入的非法 JSON。
        }
        return;
      }
    });
  };

  return {
    read<T>(section: Section, fallback: T): T {
      if (hydrated) return memory.has(section) ? memory.get(section) as T : fallback;
      const local = readLocal(section);
      return local === undefined ? fallback : local as T;
    },
    write(section: Section, data: unknown): Promise<boolean> {
      memory.set(section, data);
      let stored = false;
      try {
        localStorage.setItem(config.keys[section], JSON.stringify(data));
        stored = true;
      } catch {
        // localStorage 仅作为镜像缓存，配额不足时仍可从内存与后端读取。
      }
      config.mirror?.(section, data);
      if (runningInTauri()) return queueBackendWrite(section, data);
      return Promise.resolve(stored);
    },
    async hydrate(): Promise<void> {
      listenForExternalWrites();
      const migrations: Promise<boolean>[] = [];
      if (!runningInTauri()) {
        for (const section of sections) {
          const local = localValue(section);
          if (local !== undefined) memory.set(section, local);
        }
        hydrated = true;
        return;
      }
      let stored: Record<string, unknown> | undefined;
      try {
        stored = await invoke<Record<string, unknown>>(config.getCommand);
      } catch {
        stored = undefined;
      }
      for (const section of sections) {
        if (
          stored
          && Object.prototype.hasOwnProperty.call(stored, section)
          && (!config.validSection || config.validSection(section, stored[section]))
        ) {
          const value = stored[section];
          memory.set(section, value);
          writeLocal(section, value);
          config.mirror?.(section, value);
          continue;
        }
        const local = localValue(section);
        if (local !== undefined) {
          memory.set(section, local);
          if (stored !== undefined) migrations.push(queueBackendWrite(section, local));
        }
      }
      hydrated = true;
      await Promise.all(migrations);
    },
    resetForTests() {
      memory.clear();
      hydrated = false;
      for (const section of sections) delete pendingWrites[section];
    },
    isHydrated: () => hydrated,
    peek: (section: Section) => memory.get(section),
    readLocal,
  };
}
