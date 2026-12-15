/** Each stage uses repository webhooks. Only public Apps can be installed across accounts. */
export function githubManifest(origin: string, callback: string) {
  return {
    url: origin,
    redirect_url: origin + callback,
    hook_attributes: { url: origin + "/api/webhooks/github", active: false },
    public: true,
    default_permissions: {
      contents: "write",
      pull_requests: "write",
      checks: "read",
      metadata: "read",
    },
    default_events: [],
  };
}
