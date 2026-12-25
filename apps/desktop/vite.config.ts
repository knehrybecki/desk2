/// <reference types="vitest/config" />
import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  // Desk's window, the bar over the system and what it draws there: each has a page of its own.
  build: {
    rollupOptions: {
      input: Object.fromEntries(["index", "bar", "marks"].map((page) => [page, path.resolve(__dirname, `${page}.html`)])),
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("@xterm/")) return "vendor-xterm";
          if (id.includes("@mediapipe/")) return "vendor-mediapipe";
          if (id.includes("katex") || id.includes("highlight.js") || id.includes("lowlight") || id.includes("react-markdown") || id.includes("remark-") || id.includes("rehype-") || id.includes("unified") || id.includes("mdast") || id.includes("hast")) {
            return "vendor-markdown";
          }
          if (id.includes("@tanstack/")) return "vendor-tanstack";
          if (id.includes("lucide-react")) return "vendor-icons";
        },
      },
    },
  },
  // The window-theme test reads the mockup stylesheet as text.
  test: { css: { include: [/desk-proto\.css/] } },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
