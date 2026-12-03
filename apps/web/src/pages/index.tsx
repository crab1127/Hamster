import { Navigate, useLocation } from "react-router-dom";

/** 兼容旧链接：`/index` 现在归到 `/library/index`，query 原样带过去。 */
export default function LegacyIndex() {
  const location = useLocation();
  return (
    <Navigate
      to={{ pathname: "/library/index", search: location.search, hash: location.hash }}
      replace
    />
  );
}
