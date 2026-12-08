import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { crx } from "@crxjs/vite-plugin";
import path from "node:path";
import { defineConfig } from "vite";
import manifest from "./manifest.config.ts";

export default defineConfig({
  // CRXJS 把 manifest 里声明的入口（side panel / background / content）自动加成构建输入，
  // 再把产物路径按扩展目录结构改写回来，所以不需要手写 rollupOptions.input。
  plugins: [
    react(),
    tailwindcss(),
    babel({ presets: [reactCompilerPreset()] }),
    crx({ manifest }),
  ],
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  server: {
    // 固定端口：HMR 的 websocket 地址会被写进扩展，端口漂移会让热更新连不上。
    // 5173 留给 apps/web，这里用 5174。
    port: 5174,
    strictPort: true,
    host: "127.0.0.1",
    hmr: { port: 5174 },
    cors: {
      // 扩展页面（chrome-extension:// 源）加载 dev server 模块时必须放行。
      origin: [/^chrome-extension:\/\//, /^moz-extension:\/\//],
    },
  },
  build: {
    // 只跑在新版 Chrome/Edge，不需要向下兼容旧语法。
    target: "chrome116",
    sourcemap: true,
  },
});
