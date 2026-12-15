import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import path from "path";

/** 嵌入页嗅探浮层：React + TSX 打成单文件 IIFE，供 WebView initialization_script 注入。 */
export default defineConfig({
  publicDir: false,
  plugins: [react()],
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
