export interface RunResult {
  ok: boolean;
  /** What the app printed. Some print nothing. */
  output: string;
  /** The traces with agent work that reached Sentry, oldest first. */
  traceIds: string[];
}
