import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import path from "path";
import { copyInject } from "./scripts/copy-inject.mjs";

/** 每次写出 sniff-overlay.js 后同步到 desktop/generated（含 --watch）。 */
function copyInjectPlugin(): Plugin {
  return {
    name: "hdm-copy-inject",
    writeBundle() {
      copyInject();
    },
  };
}

/** 嵌入页嗅探浮层：React + TSX 打成单文件 IIFE，供 WebView 注入。 */
export default defineConfig({
  publicDir: false,
  plugins: [react(), copyInjectPlugin()],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  build: {
    outDir: "dist-inject",
    emptyOutDir: true,
    lib: {
      entry: path.resolve(import.meta.dirname, "src/browser-inject/main.ts"),
      name: "HdmSniffOverlay",
      formats: ["iife"],
      fileName: () => "sniff-overlay.js",
    },
    rollupOptions: {
      output: {
        inlineDynamicImports: true,
      },
    },
    minify: true,
    target: "es2020",
    cssCodeSplit: false,
  },
});
