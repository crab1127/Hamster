/// <reference types="vite/client" />
/// <reference types="@crxjs/vite-plugin/client" />

interface ImportMetaEnv {
  /** 本地 Rust 服务端地址，默认 http://127.0.0.1:18321 */
  readonly VITE_API_BASE_URL?: string;
  /** 前端素材库地址，默认 http://127.0.0.1:5173 */
  readonly VITE_WEB_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
