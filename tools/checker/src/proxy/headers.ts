const SENSITIVE_HEADER_PATTERN =
  /(?:^|-)(?:auth|authorization|token|secret|key|cookie|credential|password|session)(?:$|-)/i;

const SENSITIVE_QUERY_PARAM_PATTERN =
  /(?:key|token|secret|auth|sig|signature|password|credential|access_token)/i;

export function redactSensitiveHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    out[key] = SENSITIVE_HEADER_PATTERN.test(key) ? "[REDACTED]" : value;
  }
  return out;
}

export function redactSensitiveUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    let changed = false;
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (SENSITIVE_QUERY_PARAM_PATTERN.test(key)) {
        parsed.searchParams.set(key, "REDACTED");
        changed = true;
      }
    }
    return changed ? parsed.toString() : rawUrl;
  } catch {
    return rawUrl;
  }
}
