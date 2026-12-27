// 纯 hook 放这里：不含业务语义、不直接调业务 API，例如 useDebounce、usePagination。
// 依赖业务数据源的 hook 留在 apps/web 内；只服务单个页面的留在页面同级。
export { createExternalStore } from "./createExternalStore";
