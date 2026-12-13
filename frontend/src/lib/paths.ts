/** True on the all-groups page, with or without a trailing slash. A plain
    comparison rather than a regex, so there is no backtracking to reason about. */
export const onAllGroups = (pathname: string) =>
  pathname === "/tutor/classes" || pathname === "/tutor/classes/";
