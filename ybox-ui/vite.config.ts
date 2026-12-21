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
  build: {
    // Monaco SQL 编辑器为按需加载的独立块（约 3.7 MB），其余业务块均小于 500 KB。
    chunkSizeWarningLimit: 3800,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("monaco-editor") || id.includes("@monaco-editor")) return "monaco";
          if (
            id.includes("node_modules/react/")
            || id.includes("node_modules/react-dom/")
            || id.includes("node_modules/scheduler/")
            || id.includes("node_modules/use-sync-external-store/")
            || id.includes("node_modules/zustand/")
          ) return "react-vendor";
          if (id.includes("node_modules/@tanstack/")) return "query-vendor";
          if (id.includes("node_modules/@radix-ui/") || id.includes("node_modules/@floating-ui/")) return "radix-vendor";
          if (id.includes("node_modules/lucide-react/")) return "icons-vendor";
          return undefined;
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: { ignored: ["**/src-tauri/**"] },
  },
});

