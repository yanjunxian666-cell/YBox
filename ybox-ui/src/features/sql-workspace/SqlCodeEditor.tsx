import Editor, { loader, type OnMount } from "@monaco-editor/react";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import "monaco-editor/min/vs/editor/editor.main.css";
import "monaco-editor/esm/vs/basic-languages/sql/sql.contribution";
import { useEffect, useMemo, useRef } from "react";
import { useWorkspace } from "@/stores/workspace";
import type { TableMetadata } from "@/types/domain";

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
  completionTables?: TableMetadata[];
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
  completionTables = [],
  placeholder = "输入 SQL…",
  theme = "light",
}: SqlCodeEditorProps) {
  const runRef = useRef(onRun);
  const formatRef = useRef(onFormat);
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const editorFontSize = useWorkspace((state) => state.editorFontSize);
  const editorLineNumbers = useWorkspace((state) => state.editorLineNumbers);
  const editorHighlightLine = useWorkspace((state) => state.editorHighlightLine);
  const editorWordWrap = useWorkspace((state) => state.editorWordWrap);
  const editorAutoComplete = useWorkspace((state) => state.editorAutoComplete);
  const formatIndentSize = useWorkspace((state) => state.formatIndentSize);

  useEffect(() => { runRef.current = onRun; }, [onRun]);
  useEffect(() => { formatRef.current = onFormat; }, [onFormat]);
  useEffect(() => () => { editorRef.current = null; }, []);

  const options = useMemo(() => ({
    fontSize: editorFontSize,
    lineHeight: Math.round(editorFontSize * 1.6),
    fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--code-family").trim() || "Consolas, monospace",
    fontLigatures: false,
    minimap: { enabled: false },
    lineNumbers: editorLineNumbers ? "on" as const : "off" as const,
    lineNumbersMinChars: 3,
    scrollBeyondLastLine: false,
    automaticLayout: true,
    tabSize: formatIndentSize,
    wordWrap: editorWordWrap ? "on" as const : "off" as const,
    padding: { top: 14, bottom: 14 },
    smoothScrolling: true,
    cursorBlinking: "smooth" as const,
    cursorSmoothCaretAnimation: "on" as const,
    renderLineHighlight: editorHighlightLine ? "line" as const : "none" as const,
    overviewRulerBorder: false,
    overviewRulerLanes: 0,
    hideCursorInOverviewRuler: true,
    glyphMargin: false,
    renderWhitespace: "selection" as const,
    bracketPairColorization: { enabled: true },
    guides: { indentation: false, bracketPairs: true },
    scrollbar: { verticalScrollbarSize: 8, horizontalScrollbarSize: 8 },
    fixedOverflowWidgets: true,
    quickSuggestions: editorAutoComplete ? { other: true, strings: false, comments: false } : false,
    suggestOnTriggerCharacters: editorAutoComplete,
    placeholder,
  }), [editorAutoComplete, editorFontSize, editorHighlightLine, editorLineNumbers, editorWordWrap, formatIndentSize, placeholder]);

  useEffect(() => {
    editorRef.current?.updateOptions(options);
  }, [options]);

  const handleMount: OnMount = (editor) => {
    editorRef.current = editor;
    onMountEditor(editor);
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => runRef.current());
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyF, () => formatRef.current());
  };

  useEffect(() => {
    const disposable = monaco.languages.registerCompletionItemProvider("sql", {
      provideCompletionItems(model, position) {
        if (model !== editorRef.current?.getModel()) return;
        const word = model.getWordUntilPosition(position);
        const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
        const beforeCursor = model.getValueInRange({
          startLineNumber: position.lineNumber,
          startColumn: 1,
          endLineNumber: position.lineNumber,
          endColumn: position.column,
        });
        const afterFrom = /\b(?:FROM|JOIN|INTO|UPDATE)\s+[\w`".]*$/i.test(beforeCursor);
        const dotMatch = /([\w]+)\.\w*$/.exec(beforeCursor);
        const tableName = dotMatch?.[1];
        const keywords = [
          "SELECT", "FROM", "WHERE", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE",
          "CREATE", "TABLE", "ALTER", "DROP", "INDEX", "VIEW", "JOIN", "LEFT JOIN", "INNER JOIN",
          "RIGHT JOIN", "FULL JOIN", "ON", "GROUP BY", "ORDER BY", "HAVING", "LIMIT", "OFFSET",
          "AS", "AND", "OR", "NOT", "NULL", "IS NULL", "IS NOT NULL", "IN", "LIKE", "BETWEEN",
          "COUNT", "SUM", "AVG", "MIN", "MAX", "DISTINCT", "UNION ALL", "RETURNING", "WITH",
          "EXPLAIN",
        ];
        const suggestions: monaco.languages.CompletionItem[] = keywords.map((keyword) => ({
          label: keyword,
          kind: monaco.languages.CompletionItemKind.Keyword,
          insertText: keyword,
          range,
        }));

        if (!afterFrom && !tableName) {
          for (const table of completionTables) {
            suggestions.push({
              label: table.name,
              kind: monaco.languages.CompletionItemKind.Struct,
              detail: `${table.columns.length} 字段`,
              insertText: table.name.includes(" ") ? `"${table.name}"` : table.name,
              range,
            });
          }
        }
        if (tableName) {
          const table = completionTables.find((candidate) => candidate.name === tableName);
          if (table) {
            suggestions.length = 0;
            for (const column of table.columns) {
              suggestions.push({
                label: column.name,
                kind: column.primary_key ? monaco.languages.CompletionItemKind.Keyword : monaco.languages.CompletionItemKind.Field,
                detail: `${column.data_type}${column.nullable ? " · NULL" : ""}`,
                insertText: column.name.includes(" ") ? `"${column.name}"` : column.name,
                range,
              });
            }
          }
        }
        return { suggestions };
      },
    });
    return () => disposable.dispose();
  }, [completionTables]);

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
      options={options}
    />
  );
}

