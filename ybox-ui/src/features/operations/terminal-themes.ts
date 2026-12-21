export type TerminalThemeId = "modern" | "classic" | "glass" | "amber";
export type TerminalCursorStyle = "block" | "underline" | "bar";

export interface TerminalPalette {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  selectionInactiveBackground: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

export interface TerminalThemeOption {
  id: TerminalThemeId;
  label: string;
  description: string;
  cursorStyle: TerminalCursorStyle;
  fontWeight: number;
  fontWeightBold: number;
  letterSpacing: number;
  preview: { foreground: string; accent: string };
  xterm: TerminalPalette;
}

export const terminalThemes: TerminalThemeOption[] = [
  {
    id: "modern",
    label: "现代深色",
    description: "深灰背景，白色文字",
    cursorStyle: "bar",
    fontWeight: 400,
    fontWeightBold: 600,
    letterSpacing: 0,
    preview: { foreground: "#e6e8ec", accent: "#7dd3fc" },
    xterm: {
      background: "rgba(23, 25, 30, 0.96)",
      foreground: "#e6e8ec",
      cursor: "#7dd3fc",
      cursorAccent: "#17191e",
      selectionBackground: "#334155",
      selectionInactiveBackground: "#2a3342",
      black: "#1b1e24",
      red: "#f87171",
      green: "#34d399",
      yellow: "#fbbf24",
      blue: "#60a5fa",
      magenta: "#c084fc",
      cyan: "#22d3ee",
      white: "#e5e7eb",
      brightBlack: "#6b7280",
      brightRed: "#fca5a5",
      brightGreen: "#6ee7b7",
      brightYellow: "#fde68a",
      brightBlue: "#93c5fd",
      brightMagenta: "#d8b4fe",
      brightCyan: "#67e8f9",
      brightWhite: "#ffffff",
    },
  },
  {
    id: "classic",
    label: "经典黑绿",
    description: "黑底绿字，复古黑客风格",
    cursorStyle: "block",
    fontWeight: 500,
    fontWeightBold: 700,
    letterSpacing: 0.2,
    preview: { foreground: "#33ff66", accent: "#7dffa8" },
    xterm: {
      background: "rgba(2, 8, 5, 0.94)",
      foreground: "#33ff66",
      cursor: "#7dffa8",
      cursorAccent: "#020805",
      selectionBackground: "#124a2a",
      selectionInactiveBackground: "#0d3a20",
      black: "#03130a",
      red: "#33ff66",
      green: "#33ff66",
      yellow: "#66ff99",
      blue: "#22cc55",
      magenta: "#4dff88",
      cyan: "#66ff99",
      white: "#b3ffcc",
      brightBlack: "#1f7a3a",
      brightRed: "#66ff99",
      brightGreen: "#66ff99",
      brightYellow: "#99ffbb",
      brightBlue: "#4dff88",
      brightMagenta: "#80ffaa",
      brightCyan: "#99ffbb",
      brightWhite: "#e6ffee",
    },
  },
  {
    id: "glass",
    label: "玻璃拟态",
    description: "半透明背景，模糊效果",
    cursorStyle: "bar",
    fontWeight: 400,
    fontWeightBold: 600,
    letterSpacing: 0,
    preview: { foreground: "#f1f5f9", accent: "#7dd3fc" },
    xterm: {
      background: "rgba(12, 18, 32, 0.38)",
      foreground: "#f1f5f9",
      cursor: "#7dd3fc",
      cursorAccent: "#0c1220",
      selectionBackground: "rgba(96, 165, 250, 0.35)",
      selectionInactiveBackground: "rgba(96, 165, 250, 0.18)",
      black: "#0f172a",
      red: "#fb7185",
      green: "#4ade80",
      yellow: "#facc15",
      blue: "#60a5fa",
      magenta: "#c084fc",
      cyan: "#22d3ee",
      white: "#e2e8f0",
      brightBlack: "#64748b",
      brightRed: "#fda4af",
      brightGreen: "#86efac",
      brightYellow: "#fde047",
      brightBlue: "#93c5fd",
      brightMagenta: "#d8b4fe",
      brightCyan: "#67e8f9",
      brightWhite: "#ffffff",
    },
  },
  {
    id: "amber",
    label: "复古琥珀",
    description: "黑底橙黄色字符",
    cursorStyle: "block",
    fontWeight: 500,
    fontWeightBold: 700,
    letterSpacing: 0.2,
    preview: { foreground: "#ffb000", accent: "#ffd166" },
    xterm: {
      background: "rgba(10, 5, 0, 0.94)",
      foreground: "#ffb000",
      cursor: "#ffd166",
      cursorAccent: "#0a0500",
      selectionBackground: "#4a3000",
      selectionInactiveBackground: "#3a2600",
      black: "#1a0f00",
      red: "#ffb000",
      green: "#ffc233",
      yellow: "#ffd166",
      blue: "#e09b00",
      magenta: "#ffc94d",
      cyan: "#ffd980",
      white: "#ffe6b3",
      brightBlack: "#8a5a00",
      brightRed: "#ffc233",
      brightGreen: "#ffd166",
      brightYellow: "#ffe299",
      brightBlue: "#ffb000",
      brightMagenta: "#ffd980",
      brightCyan: "#ffe6b3",
      brightWhite: "#fff5d6",
    },
  },
];

export function terminalThemeOption(id: TerminalThemeId | undefined): TerminalThemeOption {
  return terminalThemes.find((theme) => theme.id === id) ?? terminalThemes[0];
}
