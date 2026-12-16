import type { FactoryStage } from "../core/factory-types.ts";

// sentry-manual: factory-sign-in
/** Same project and scope checks for deployed tokens and tokens entered in the wizard. */
export const integrationCanAccess = async (
  baseUrl: string,
  token: string,
  stage: FactoryStage,
  org: string,
  slugs: readonly string[]
) => {
  if (!token || /\s/u.test(token)) {
    return false;
  }
  const get = (path: string) =>
    fetch(`${baseUrl}/${path}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
      redirect: "manual",
    });
  const auth = await get("");
  if (!auth.ok) {
    return false;
  }
  // Legacy personal and integration tokens can have the same format and scopes.
  // Only the integration's proxy user should ever post the factory's own notes.
  const identity = await auth.json<{
    user?: { email?: string };
    auth?: { scopes?: string[] };
  }>();
  if (identity.user?.email?.endsWith("@proxy-user.sentry.io") !== true) {
    return false;
  }
  const scopes = identity.auth?.scopes ?? [];
  const needed = ["event:read", "org:read", "project:read"];
  if (stage === "prod") {
    needed.push("event:write", "team:read");
  }
  if (!needed.every((scope) => scopes.includes(scope))) {
    return false;
  }
  // Never retain a personal deployment token or a write token in a preview.
  const allowed = new Set([...needed, "team:read", "member:read"]);
  if (scopes.some((scope) => !allowed.has(scope))) {
    return false;
  }
  const projects = await Promise.all(
    slugs.map(async (slug) => {
      const project = await get(`projects/${org}/${slug}/`);
      await project.body?.cancel();
      return project.ok;
    })
  );
  return !projects.includes(false);
};
// sentry-manual-end
