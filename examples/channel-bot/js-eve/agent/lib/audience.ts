/**
 * Whether prompts, replies and request text may reach Sentry for a
 * conversation: only where everyone in the channel can already read them.
 * eve's audiences are "public", "private" and "unknown"; anything not
 * public is treated as private.
 */
// sentry-manual: per-channel-audience
export function recordsContent(audience: string | undefined): boolean {
  return audience === "public";
}
// sentry-manual-end
