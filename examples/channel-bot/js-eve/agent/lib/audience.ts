/**
 * Whether a tool may send conversation text to Sentry: only where everyone in
 * the channel can already read it. This is the rule eve applies to its own
 * model calls in production. eve's audiences are "public", "private" and
 * "unknown"; anything not public is treated as private.
 */
// sentry-manual: nested-call-audience
export function recordsContent(audience: string | undefined): boolean {
  return audience === "public";
}
// sentry-manual-end
