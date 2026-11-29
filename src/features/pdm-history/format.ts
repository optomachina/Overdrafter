export function stateLabel(state: string) {
  const labels: Record<string, string> = { work_in_progress: "Work in progress", pending_approval: "Pending approval", released: "Released", obsolete: "Obsolete" };
  return labels[state] ?? state;
}
export function shortDate(date: string) { return new Date(date).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" }); }
