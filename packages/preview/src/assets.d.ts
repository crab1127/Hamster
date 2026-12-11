/**
 * Vite 的 `?url` 资源导入（pdf.js worker 用）。
 *
 * 包内不依赖 `vite/client` 类型：这个包只产源码，由宿主打包，
 * 声明一下就够了，省掉一个 devDependency。
 */
declare module "*?url" {
  const src: string;
  export default src;
}
