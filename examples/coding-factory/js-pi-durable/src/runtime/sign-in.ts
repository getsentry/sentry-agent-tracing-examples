// A short session for this stage's operator. The authorization code and OAuth tokens
// never enter the UI, durable storage, or the webhook tracing wrapper.
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

import { factoryConfig } from "./stage.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

// sentry-manual: factory-sign-in
const LOGIN = "__Host-factory-login";
const SESSION = "__Host-factory-session";
const CALLBACK = "/api/factory/callback";
const HOUR = 3600;

export function redirect(path: string, cookie?: string) {
  const headers = new Headers({ location: path });
  if (cookie) {
    headers.append("set-cookie", cookie);
  }
  return new Response(null, { status: 303, headers });
}

function setCookie(name: string, value: string, seconds: number) {
  return `${name}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Lax`;
}

function cookie(req: Request, name: string) {
  return req.headers
    .get("cookie")
    ?.split(/; */)
    .find((pair) => pair.startsWith(name + "="))
    ?.slice(name.length + 1);
}

export function signInConfigured(env: FactoryWorkerEnv): boolean {
  return Boolean(
    env.SENTRY_OAUTH_CLIENT_ID &&
    env.SENTRY_OAUTH_CLIENT_SECRET &&
    env.FACTORY_OPERATOR_ID &&
    env.FACTORY_ORIGIN
  );
}

function sign(env: FactoryWorkerEnv, purpose: string, value: string) {
  return createHmac("sha256", env.SENTRY_OAUTH_CLIENT_SECRET!)
    .update(
      JSON.stringify([
        purpose,
        env.FACTORY_ORIGIN,
        factoryConfig.sentryOrg,
        env.FACTORY_OPERATOR_ID,
        value,
      ])
    )
    .digest("base64url");
}

function matches(value: string | null, expected: string) {
  const given = Buffer.from(value ?? "");
  return (
    given.length === expected.length &&
    timingSafeEqual(given, Buffer.from(expected))
  );
}

export function signIn(env: FactoryWorkerEnv) {
  const verifier = randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    client_id: env.SENTRY_OAUTH_CLIENT_ID!,
    response_type: "code",
    redirect_uri: env.FACTORY_ORIGIN + CALLBACK,
    scope: "org:read",
    state: sign(env, "login", verifier),
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  return redirect(
    `https://sentry.io/oauth/authorize/?${params}`,
    setCookie(LOGIN, verifier, 600)
  );
}

export async function callback(req: Request, env: FactoryWorkerEnv) {
  const params = new URL(req.url).searchParams;
  const verifier = cookie(req, LOGIN);
  const code = params.get("code");
  const clear = setCookie(LOGIN, "", 0);
  const denied = () => redirect("/?notice=denied", clear);
  if (
    !verifier ||
    !code ||
    !matches(params.get("state"), sign(env, "login", verifier))
  ) {
    return denied();
  }

  const response = await fetch("https://sentry.io/oauth/token/", {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({
      client_id: env.SENTRY_OAUTH_CLIENT_ID!,
      client_secret: env.SENTRY_OAUTH_CLIENT_SECRET!,
      grant_type: "authorization_code",
      redirect_uri: env.FACTORY_ORIGIN + CALLBACK,
      code_verifier: verifier,
      code,
    }),
  });
  if (!response.ok) {
    return denied();
  }
  const { access_token, user } = await response.json<{
    access_token?: string;
    user?: { id: string };
  }>();
  if (!access_token || user?.id !== env.FACTORY_OPERATOR_ID) {
    return denied();
  }
  // OAuth grants access to the organization selected during sign-in.
  const org = await fetch(
    `https://sentry.io/api/0/organizations/${factoryConfig.sentryOrg}/`,
    {
      headers: { authorization: `Bearer ${access_token}` },
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    }
  );
  if (
    !org.ok ||
    (await org.json<{ slug: string }>()).slug !== factoryConfig.sentryOrg
  ) {
    return denied();
  }

  const session = `${Date.now() + HOUR * 1000}.${randomBytes(24).toString("base64url")}`;
  const result = redirect("/", clear);
  result.headers.append(
    "set-cookie",
    setCookie(SESSION, session + "." + sign(env, "session", session), HOUR)
  );
  return result;
}

// sentry-manual-end

export function signOut() {
  return redirect("/", setCookie(SESSION, "", 0));
}

/** The manifest callback must return to the same signed-in browser that started it. */
export function githubState(
  req: Request,
  env: FactoryWorkerEnv
): string | undefined {
  const session = cookie(req, SESSION);
  if (!session || !signInConfigured(env)) {
    return;
  }
  const [expires, nonce, mac] = session.split(".");
  if (!nonce || !mac || !(Number(expires) > Date.now())) {
    return;
  }
  if (!matches(mac, sign(env, "session", `${expires}.${nonce}`))) {
    return;
  }
  return sign(env, "github", session);
}
