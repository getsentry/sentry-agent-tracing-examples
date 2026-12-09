// Env-first configuration, so the same file works from local dev to a real
// deployment without edits. Absent vars fall back to demo-friendly defaults.
// Same spellings the other two demos accept, so one documented value turns a
// direction off in every app.
const DISABLED_FLAG_VALUES = new Set(["false", "0", "no", "off"]);

export function envFlag(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  return !DISABLED_FLAG_VALUES.has(raw.trim().toLowerCase());
}
