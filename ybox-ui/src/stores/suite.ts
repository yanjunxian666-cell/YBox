import { create } from "zustand";
import type { DockerView } from "@/features/docker/docker-api";
import type { OperationsCreateCommand, OperationsServerCommand, OperationsTab } from "@/pages/OperationsPage";
import type { SettingsCategory } from "@/pages/SettingsPage";
import type { TestingView } from "@/pages/TestingPage";
import type { ToolId } from "@/pages/ToolboxPage";
import type { QrConfig } from "@/features/toolbox/qrcode/QrCodeTool";
import type { SpeedTestCommand } from "@/features/toolbox/speed-test/SpeedTestTool";
import type { SpeedTestNode } from "@/features/toolbox/speed-test/speed-test-api";

export type SuiteSection = "home" | "database" | "operations" | "testing" | "docker" | "toolbox" | "settings";

const defaultQrConfig: QrConfig = { content: "", size: 400, level: "M", format: "png", border: 2 };

interface SuiteState {
  section: SuiteSection;
  toolboxTool: ToolId;
  qrConfig: QrConfig;
  speedCommand?: SpeedTestCommand;
  testingView: TestingView;
  operationsTab: OperationsTab;
  operationsServerCommand?: OperationsServerCommand;
  operationsCreateCommand?: OperationsCreateCommand;
  dockerView: DockerView;
  settingsCategory: SettingsCategory;
  selectSection: (section: SuiteSection) => void;
  setToolboxTool: (tool: ToolId) => void;
  updateQrConfig: (patch: Partial<QrConfig>) => void;
  commandSpeed: (action: SpeedTestCommand["action"], node?: SpeedTestNode) => void;
  setTestingView: (view: TestingView) => void;
  setOperationsTab: (tab: OperationsTab) => void;
  openServer: (serverId: string, action: OperationsServerCommand["action"]) => void;
  createServer: (protocol: OperationsCreateCommand["protocol"]) => void;
  setDockerView: (view: DockerView) => void;
  setSettingsCategory: (category: SettingsCategory) => void;
  applyView: (section: string, view?: string) => void;
}

let speedSequence = 0;

export const useSuite = create<SuiteState>((set, get) => ({
  section: "home",
  toolboxTool: "qrcode",
  qrConfig: defaultQrConfig,
  speedCommand: undefined,
  testingView: "request",
  operationsTab: "servers",
  operationsServerCommand: undefined,
  operationsCreateCommand: undefined,
  dockerView: "overview",
  settingsCategory: "appearance",
  selectSection: (section) => set({ section }),
  setToolboxTool: (toolboxTool) => set({ toolboxTool }),
  updateQrConfig: (patch) => set({ qrConfig: { ...get().qrConfig, ...patch } }),
  commandSpeed: (action, node) => {
    speedSequence += 1;
    set({ speedCommand: { id: speedSequence, action, node } });
  },
  setTestingView: (testingView) => set({ testingView }),
  setOperationsTab: (operationsTab) => set({ operationsTab }),
  openServer: (serverId, action) => set({
    section: "operations",
    operationsTab: "servers",
    operationsServerCommand: {
      id: (get().operationsServerCommand?.id ?? 0) + 1,
      serverId,
      action,
    },
  }),
  createServer: (protocol) => set({
    section: "operations",
    operationsTab: "servers",
    operationsCreateCommand: {
      id: (get().operationsCreateCommand?.id ?? 0) + 1,
      protocol,
    },
  }),
  setDockerView: (dockerView) => set({ dockerView }),
  setSettingsCategory: (settingsCategory) => set({ settingsCategory }),
  applyView: (section, view) => {
    if (!view) return;
    if (section === "toolbox") set({ toolboxTool: view as ToolId });
    else if (section === "testing") set({ testingView: view as TestingView });
    else if (section === "operations") set({ operationsTab: view as OperationsTab });
    else if (section === "docker") set({ dockerView: view as DockerView });
    else if (section === "settings") set({ settingsCategory: view as SettingsCategory });
  },
}));
