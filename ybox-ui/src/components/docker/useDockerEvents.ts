import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { listen } from "@tauri-apps/api/event";
import { dockerApi } from "./docker-api";

const eventQueryKeys: Record<string, string[]> = {
  container: ["containers", "overview", "inspect", "stats"],
  image: ["images", "overview", "disk-usage"],
  network: ["networks", "overview", "containers", "inspect"],
  volume: ["volumes", "overview", "disk-usage"],
};
const allEventKeys = ["containers", "overview", "images", "networks", "volumes", "inspect", "stats", "disk-usage"];

export function useDockerEvents(active: boolean, epoch = 0) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!active) return;
    let alive = true;
    let timer: number | undefined;
    let unlisten: (() => void) | undefined;
    let sessionId: string | null = null;
    const pending = new Set<string>();
    const flush = () => {
      timer = undefined;
      if (!alive) return;
      const keys = pending.has("all")
        ? allEventKeys
        : Array.from(pending).flatMap((type) => eventQueryKeys[type] ?? []);
      pending.clear();
      for (const key of new Set(keys)) {
        void queryClient.invalidateQueries({ queryKey: ["docker", key] });
      }
    };
    const schedule = (type: string) => {
      pending.add(type in eventQueryKeys ? type : "all");
      if (timer === undefined) timer = window.setTimeout(flush, 280);
    };
    void listen<{ type?: string }>("docker-event", (event) => {
      if (!alive) return;
      schedule(event.payload?.type ?? "");
    })
      .then((stop) => {
        if (alive) unlisten = stop;
        else stop();
      })
      .catch(() => undefined);
    void dockerApi.startEvents()
      .then((id) => {
        if (!alive) {
          void dockerApi.stopEvents(id).catch(() => undefined);
          return;
        }
        sessionId = id;
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      if (timer !== undefined) window.clearTimeout(timer);
      unlisten?.();
      if (sessionId) {
        const current = sessionId;
        sessionId = null;
        void dockerApi.stopEvents(current).catch(() => undefined);
      }
    };
  }, [active, epoch, queryClient]);
}
