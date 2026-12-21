import type { DockerEvent } from "./useDockerEvents";

const MAX_EVENTS = 200;

let events: DockerEvent[] = [];
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/**
 * Docker events are shared by every view, so they live outside React state:
 * pushing an event must not re-render the whole Docker page.
 */
export const dockerEventStore = {
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  getSnapshot() {
    return events;
  },
  push(event: DockerEvent) {
    events = [event, ...events].slice(0, MAX_EVENTS);
    emit();
  },
  clear() {
    events = [];
    emit();
  },
};
