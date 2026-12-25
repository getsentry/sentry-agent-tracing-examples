export function asRecord(v: unknown): Record<string, unknown> | undefined {
  return typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

/** Returns a request body's JSON object, or undefined when the body is anything else. */
export function parseJsonBody(body: string | undefined): Record<string, unknown> | undefined {
  try {
    return asRecord(JSON.parse(body ?? ""));
  } catch {
    return undefined;
  }
}
