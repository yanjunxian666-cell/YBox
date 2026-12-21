import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  resolve: {
    alias: [
      {
        find: "@",
        replacement: fileURLToPath(new URL("./src", import.meta.url)),
      },
      {
        find: /^monaco-editor$/,
        replacement: "monaco-editor/esm/vs/editor/editor.api.js",
      },
    ],
  },
  optimizeDeps: {
    exclude: ["monaco-editor"],
    include: [
      "monaco-editor/esm/vs/editor/editor.api.js",
      "monaco-editor/esm/vs/basic-languages/sql/sql.contribution",
    ],
  },
  worker: {
    format: "es",
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
});

