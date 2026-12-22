import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { WorkspaceSnapshot } from "../types/domain";
import type { TerminalThemeId } from "@/features/operations/terminal-themes";

export type TabKind = WorkspaceSnapshot["tabs"][number]["kind"];
export type Accent = "neutral" | "slate" | "indigo" | "blue" | "teal" | "green" | "amber" | "orange" | "red" | "pink" | "purple";
export type WorkspacePane = "sidebar" | "inspector" | "assistant";
export type WorkspacePaneWidths = Partial<Record<WorkspacePane, number>>;
export type SqlKeywordCase = "upper" | "lower";
export type SqlIndentSize = 2 | 4;
export type Language = "zh" | "en";

export interface WorkspaceTab {
  id: string;
  kind: TabKind;
  title: string;
  table?: string;
  schema?: string;
  database?: string;
  connectionId?: string;
  sqlId?: string;
  initialSql?: string;
}

interface WorkspaceState {
  activeConnectionId: string | null;
  database: string;
  schema: string;
  tabs: WorkspaceTab[];
  activeTabId: string | null;
  sidebarOpen: boolean;
  inspectorOpen: boolean;
  paneWidths: WorkspacePaneWidths;
  theme: "light" | "dark" | "system";
  accent: Accent;
  navigationPosition: "side" | "top";
  navigationCollapsed: boolean;
  pageSize: number;
  queryTimeout: number;
  defaultReadonly: boolean;
  showTableComments: boolean;
  showFieldTypes: boolean;
  confirmSqlQuery: boolean;
  confirmSqlInsert: boolean;
  confirmSqlUpdate: boolean;
  confirmSqlDelete: boolean;
  uiFontSize: number;
  tableFontSize: number;
  tableMonospace: boolean;
  editorFontSize: number;
  editorLineNumbers: boolean;
  editorHighlightLine: boolean;
  editorWordWrap: boolean;
  editorAutoComplete: boolean;
  formatKeywordCase: SqlKeywordCase;
  formatIndentSize: SqlIndentSize;
  terminalTheme: TerminalThemeId;
  language: Language;
  openTab: (tab: Omit<WorkspaceTab, "id"> & { id?: string }) => string;
  closeTab: (id: string) => void;
  closeOtherTabs: (id: string) => void;
  updateTab: (id: string, patch: Partial<WorkspaceTab>) => void;
  setActiveTab: (id: string) => void;
  setConnection: (id: string | null, database?: string, schema?: string) => void;
  setDatabase: (database: string, schema?: string) => void;
  setSchema: (schema: string) => void;
  setSidebarOpen: (open: boolean) => void;
  setInspectorOpen: (open: boolean) => void;
  setPaneWidths: (paneWidths: WorkspacePaneWidths) => void;
  setTheme: (theme: "light" | "dark" | "system") => void;
  setAccent: (accent: Accent) => void;
  setNavigationPosition: (navigationPosition: "side" | "top") => void;
  setNavigationCollapsed: (navigationCollapsed: boolean) => void;
  setSettings: (settings: Partial<Pick<WorkspaceState,
    | "pageSize"
    | "queryTimeout"
    | "defaultReadonly"
    | "showTableComments"
    | "showFieldTypes"
    | "confirmSqlQuery"
    | "confirmSqlInsert"
    | "confirmSqlUpdate"
    | "confirmSqlDelete"
    | "uiFontSize"
    | "tableFontSize"
    | "tableMonospace"
    | "editorFontSize"
    | "editorLineNumbers"
    | "editorHighlightLine"
    | "editorWordWrap"
    | "editorAutoComplete"
    | "formatKeywordCase"
    | "formatIndentSize"
    | "terminalTheme"
  >>) => void;
  setLanguage: (language: Language) => void;
  resetWorkspace: () => void;
  clearInitialSql: (tabId: string) => void;
}

let tabSequence = 0;

const initialTabs: WorkspaceTab[] = [
  { id: "welcome", kind: "overview", title: "概览" },
];

export const useWorkspace = create<WorkspaceState>()(
  persist(
    (set, get) => ({
      activeConnectionId: null,
      database: "",
      schema: "",
      tabs: initialTabs,
      activeTabId: "welcome",
      sidebarOpen: true,
      inspectorOpen: false,
      paneWidths: {},
      theme: "light",
      accent: "neutral",
      navigationPosition: "side",
      navigationCollapsed: true,
      pageSize: 100,
      queryTimeout: 30,
      defaultReadonly: false,
      showTableComments: true,
      showFieldTypes: true,
      confirmSqlQuery: false,
      confirmSqlInsert: true,
      confirmSqlUpdate: true,
      confirmSqlDelete: true,
      uiFontSize: 13,
      tableFontSize: 14,
      tableMonospace: false,
      editorFontSize: 14,
      editorLineNumbers: false,
      editorHighlightLine: false,
      editorWordWrap: true,
      editorAutoComplete: true,
      formatKeywordCase: "upper",
      formatIndentSize: 2,
      terminalTheme: "modern",
      language: "zh",
      openTab: (tab) => {
        const existing = get().tabs.find(
          (candidate) =>
            candidate.kind === tab.kind &&
            candidate.table === tab.table &&
            candidate.schema === tab.schema &&
            candidate.connectionId === tab.connectionId &&
            candidate.database === tab.database &&
            (tab.kind !== "sql" || candidate.sqlId === tab.sqlId),
        );
        if (existing) {
          set({ activeTabId: existing.id });
          return existing.id;
        }
        const id = tab.id ?? `tab-${Date.now()}-${tabSequence++}`;
        set((state) => ({ tabs: [...state.tabs, { ...tab, id }], activeTabId: id }));
        return id;
      },
      closeTab: (id) => {
        set((state) => {
          const index = state.tabs.findIndex((tab) => tab.id === id);
          const tabs = state.tabs.filter((tab) => tab.id !== id);
          const nextTabs = tabs.length ? tabs : initialTabs;
          const activeTabId =
            state.activeTabId === id
              ? nextTabs[Math.min(index, nextTabs.length - 1)]?.id ?? null
              : state.activeTabId;
          return { tabs: nextTabs, activeTabId };
        });
      },
      closeOtherTabs: (id) =>
        set((state) => ({
          tabs: state.tabs.filter((tab) => tab.id === id),
          activeTabId: id,
        })),
      updateTab: (id, patch) =>
        set((state) => ({
          tabs: state.tabs.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab)),
        })),
      setActiveTab: (id) => set({ activeTabId: id }),
      setConnection: (id, database = "", schema = "") =>
        set({ activeConnectionId: id, database, schema }),
      setDatabase: (database, schema = "") => set({ database, schema }),
      setSchema: (schema) => set({ schema }),
      setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
      setInspectorOpen: (inspectorOpen) => set({ inspectorOpen }),
      setPaneWidths: (paneWidths) => set({ paneWidths }),
      setTheme: (theme) => set({ theme }),
      setAccent: (accent) => set({ accent }),
      setNavigationPosition: (navigationPosition) => set({ navigationPosition }),
      setNavigationCollapsed: (navigationCollapsed) => set({ navigationCollapsed }),
      setSettings: (settings) => set(settings),
      setLanguage: (language) => set({ language }),
      resetWorkspace: () =>
        set({
          activeConnectionId: null,
          database: "",
          schema: "",
          tabs: initialTabs,
          activeTabId: "welcome",
        }),
      clearInitialSql: (tabId) =>
        set((state) => ({
          tabs: state.tabs.map((tab) =>
            tab.kind === "sql" && tab.id === tabId && tab.initialSql
              ? { ...tab, initialSql: undefined }
              : tab,
          ),
        })),
    }),
    {
      name: "ybox-workspace",
      version: 1,
      migrate: (persisted) => ({
        ...(persisted as WorkspaceState),
        navigationCollapsed: true,
        language: (persisted as Partial<WorkspaceState>).language ?? "zh",
      }),
      partialize: (state) => ({
        theme: state.theme,
        accent: state.accent,
        navigationPosition: state.navigationPosition,
        navigationCollapsed: state.navigationCollapsed,
        paneWidths: state.paneWidths,
        pageSize: state.pageSize,
        queryTimeout: state.queryTimeout,
        defaultReadonly: state.defaultReadonly,
        showTableComments: state.showTableComments,
        showFieldTypes: state.showFieldTypes,
        confirmSqlQuery: state.confirmSqlQuery,
        confirmSqlInsert: state.confirmSqlInsert,
        confirmSqlUpdate: state.confirmSqlUpdate,
        confirmSqlDelete: state.confirmSqlDelete,
        uiFontSize: state.uiFontSize,
        tableFontSize: state.tableFontSize,
        tableMonospace: state.tableMonospace,
        editorFontSize: state.editorFontSize,
        editorLineNumbers: state.editorLineNumbers,
        editorHighlightLine: state.editorHighlightLine,
        editorWordWrap: state.editorWordWrap,
        editorAutoComplete: state.editorAutoComplete,
        formatKeywordCase: state.formatKeywordCase,
        formatIndentSize: state.formatIndentSize,
        terminalTheme: state.terminalTheme,
        language: state.language,
      }),
    },
  ),
);

