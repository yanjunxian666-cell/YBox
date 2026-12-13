import Editor, { loader, type OnMount } from "@monaco-editor/react";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import "monaco-editor/min/vs/editor/editor.main.css";
import "monaco-editor/esm/vs/basic-languages/sql/sql.contribution";
import { useEffect, useRef } from "react";

loader.config({ monaco });

self.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

const beforeMount = (monacoInstance: typeof monaco) => {
  monacoInstance.editor.defineTheme("ybox-light", {
    base: "vs",
    inherit: true,
    rules: [
      { token: "keyword", foreground: "3158a6" },
      { token: "string", foreground: "237652" },
      { token: "number", foreground: "865b1f" },
      { token: "comment", foreground: "626267", fontStyle: "italic" },
      { token: "operator", foreground: "4d4d52" },
    ],
    colors: {
      "editor.background": "#ffffff",
      "editor.foreground": "#171717",
      "editor.lineHighlightBackground": "#f7f7f8",
      "editorLineNumber.foreground": "#76767d",
      "editorLineNumber.activeForeground": "#2b2b30",
      "editor.selectionBackground": "#d8e4ff",
      "editor.inactiveSelectionBackground": "#ebebed",
      "editorCursor.foreground": "#171717",
      "editorIndentGuide.background1": "#e6e6e8",
      "editorWidget.background": "#f7f7f8",
      "editorWidget.border": "#e6e6e8",
    },
  });
  monacoInstance.editor.defineTheme("ybox-dark", {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "keyword", foreground: "a7bcff" },
      { token: "string", foreground: "8ed5ae" },
      { token: "number", foreground: "edc286" },
      { token: "comment", foreground: "aaaab2", fontStyle: "italic" },
    ],
    colors: {
      "editor.background": "#1c1c1f",
      "editor.foreground": "#f2f2f3",
      "editor.lineHighlightBackground": "#252529",
      "editorLineNumber.foreground": "#aaaab2",
      "editorLineNumber.activeForeground": "#f2f2f3",
      "editor.selectionBackground": "#364970",
      "editor.inactiveSelectionBackground": "#2b2b30",
      "editorCursor.foreground": "#f2f2f3",
      "editorIndentGuide.background1": "#323236",
      "editorWidget.background": "#222225",
      "editorWidget.border": "#323236",
    },
  });
};

interface SqlCodeEditorProps {
  value: string;
  modelPath?: string;
  onChange: (value: string) => void;
  onRun: () => void;
  onFormat: () => void;
  onMountEditor: (editor: monaco.editor.IStandaloneCodeEditor) => void;
  placeholder?: string;
  theme?: "light" | "dark";
}

export function SqlCodeEditor({
  value,
  modelPath,
  onChange,
  onRun,
  onFormat,
  onMountEditor,
  placeholder = "输入 SQL…",
  theme = "light",
}: SqlCodeEditorProps) {
  const runRef = useRef(onRun);
  const formatRef = useRef(onFormat);

  useEffect(() => { runRef.current = onRun; }, [onRun]);
  useEffect(() => { formatRef.current = onFormat; }, [onFormat]);

  const handleMount: OnMount = (editor) => {
    onMountEditor(editor);
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => runRef.current());
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyF, () => formatRef.current());
  };

  return (
    <Editor
      height="100%"
      path={modelPath}
      language="sql"
      theme={theme === "dark" ? "ybox-dark" : "ybox-light"}
      value={value}
      onChange={(nextValue) => onChange(nextValue ?? "")}
      onMount={handleMount}
      beforeMount={beforeMount}
      loading={<div className="p-4 text-sm text-muted-foreground">正在加载 SQL 编辑器…</div>}
      options={{
        fontSize: 13,
        lineHeight: 21,
        fontFamily: "'IBM Plex Mono', 'Cascadia Code', Consolas, monospace",
        fontLigatures: true,
        minimap: { enabled: false },
        lineNumbersMinChars: 3,
        scrollBeyondLastLine: false,
        automaticLayout: true,
        tabSize: 2,
        wordWrap: "on",
        padding: { top: 14, bottom: 14 },
        smoothScrolling: true,
        cursorBlinking: "smooth",
        cursorSmoothCaretAnimation: "on",
        renderLineHighlight: "line",
        overviewRulerBorder: false,
        overviewRulerLanes: 0,
        hideCursorInOverviewRuler: true,
        glyphMargin: false,
        renderWhitespace: "selection",
        bracketPairColorization: { enabled: true },
        guides: { indentation: false, bracketPairs: true },
        scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
        fixedOverflowWidgets: true,
        quickSuggestions: { other: true, strings: false, comments: false },
        suggestOnTriggerCharacters: true,
        placeholder,
      }}
    />
  );
}

