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

interface SqlCodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  onRun: () => void;
  onFormat: () => void;
  onMountEditor: (editor: monaco.editor.IStandaloneCodeEditor) => void;
  placeholder?: string;
  theme?: "light" | "dark";
}

export function SqlCodeEditor({
  value,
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
      language="sql"
      theme={theme}
      value={value}
      onChange={(nextValue) => onChange(nextValue ?? "")}
      onMount={handleMount}
      loading={<div className="p-4 text-sm text-muted-foreground">正在加载 SQL 编辑器…</div>}
      options={{
        fontSize: 13,
        fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
        minimap: { enabled: false },
        lineNumbersMinChars: 3,
        scrollBeyondLastLine: false,
        automaticLayout: true,
        tabSize: 2,
        wordWrap: "on",
        padding: { top: 14, bottom: 14 },
        smoothScrolling: true,
        cursorBlinking: "smooth",
        renderLineHighlight: "all",
        overviewRulerBorder: false,
        hideCursorInOverviewRuler: true,
        scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
        fixedOverflowWidgets: true,
        quickSuggestions: { other: true, strings: false, comments: false },
        suggestOnTriggerCharacters: true,
        placeholder,
      }}
    />
  );
}

