import { Navigate, useLocation } from "react-router-dom";

/** 旧书签/深链重定向时保留 query 与 hash（与 appRouter 默认页行为一致）。 */
export function RedirectKeepingSearch({ to }: { to: string }) {
  const location = useLocation();
  const hashIndex = to.indexOf("#");
  const pathname = hashIndex >= 0 ? to.slice(0, hashIndex) : to;
  const hash = hashIndex >= 0 ? to.slice(hashIndex) : location.hash;

  return (
    <Navigate
      to={{ pathname, search: location.search, hash }}
      replace
    />
  );
}
