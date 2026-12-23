export interface RunResult {
  ok: boolean;
  /** What the app printed. Some print nothing. */
  output: string;
  /** The traces with agent work, oldest first. Empty when the app sent none. */
  traceIds: string[];
}
