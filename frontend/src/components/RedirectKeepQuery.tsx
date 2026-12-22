import { Navigate, useLocation } from "react-router-dom";

/** Sends an old address to its new one with everything after the path kept: a
 *  reminder's `?slot=7` opens a lesson and a checklist's `#taught-before` opens a
 *  section, and a plain `<Navigate>` would drop both. */
export default function RedirectKeepQuery({ to, hash }: Readonly<{ to: string; hash?: string }>) {
  const here = useLocation();
  return <Navigate to={{ pathname: to, search: here.search, hash: hash ?? here.hash }} replace />;
}
