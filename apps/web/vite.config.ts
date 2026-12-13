import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import { defineConfig } from 'vite'
import tailwindcss from "@tailwindcss/vite";
import path from "path";

// https://vite.dev/config/
export default defineConfig({
  devtools: {
    // Remove this `apply` property to enable devtools for build as well
    apply: 'serve',
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
      // 素材模块的私有实现目录（`_` 不进路由）。库进了 URL 后真实路径是
      // `src/pages/library/[libraryId]/assets`，跨文件引用写全路径太长，给个短别名。
      "@assets": path.resolve(
        import.meta.dirname,
        "./src/pages/library/[libraryId]/assets",
      ),
    },
  },
  // 浏览器开发时 /api 走 Vite 代理到独立运行的服务端；Tauri 里前端直接请求壳给出的地址。
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: {
      "/api": {
        target: process.env.VITE_API_BASE_URL || "http://127.0.0.1:18321",
        changeOrigin: true,
      },
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    babel({ presets: [reactCompilerPreset()] })
  ],
})
