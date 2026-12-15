/** Each stage uses repository webhooks. Only public Apps can be installed across accounts. */
export const githubManifest = (origin: string, callbackPath: string) => ({
  url: origin,
  redirect_url: origin + callbackPath,
  hook_attributes: { url: `${origin}/api/webhooks/github`, active: false },
  public: true,
  default_permissions: {
    contents: "write",
    pull_requests: "write",
    checks: "read",
    metadata: "read",
  },
  default_events: [],
});
