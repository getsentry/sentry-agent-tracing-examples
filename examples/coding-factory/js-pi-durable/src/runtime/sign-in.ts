// A short session for this stage's operator. The authorization code and OAuth tokens
// never enter the UI, durable storage, or the webhook tracing wrapper.
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

import { hasText } from "../core/text.ts";
import { factoryConfig } from "./stage.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

// sentry-manual: factory-sign-in
const LOGIN = "__Host-factory-login";
const SESSION = "__Host-factory-session";
const CALLBACK = "/api/factory/callback";
const HOUR = 3600;

export const redirect = (path: string, cookie?: string) => {
  const headers = new Headers({ location: path });
  if (hasText(cookie)) {
    headers.append("set-cookie", cookie);
  }
  return new Response(null, { status: 303, headers });
};

/** Returns the operator to the ticket on the board page they came from. */
export const backToTicket = (
  form: URLSearchParams,
  ticket: string,
  notice?: string
) => {
  const back = new URLSearchParams({ ticket });
  const page = form.get("page");
  if (hasText(page) && /^[1-9]\d*$/u.test(page)) {
    back.set("page", page);
  }
  if (hasText(notice)) {
    back.set("notice", notice);
  }
  return redirect(`/?${back.toString()}`);
};

const setCookie = (name: string, value: string, seconds: number) =>
  `${name}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Lax`;

const cookie = (req: Request, name: string) =>
  req.headers
    .get("cookie")
    ?.split(/; */u)
    .find((pair) => pair.startsWith(`${name}=`))
    ?.slice(name.length + 1);

export const signInConfigured = (env: FactoryWorkerEnv): boolean =>
  Boolean(
    hasText(env.SENTRY_OAUTH_CLIENT_ID) &&
    hasText(env.SENTRY_OAUTH_CLIENT_SECRET) &&
    hasText(env.FACTORY_OPERATOR_ID) &&
    env.FACTORY_ORIGIN
  );

const credentials = (env: FactoryWorkerEnv) => {
  const { SENTRY_OAUTH_CLIENT_ID: id, SENTRY_OAUTH_CLIENT_SECRET: secret } =
    env;
  if (!hasText(id) || !hasText(secret)) {
    throw new Error("Sentry sign-in is not configured");
  }
  return { id, secret };
};

const sign = (env: FactoryWorkerEnv, purpose: string, value: string) =>
  createHmac("sha256", credentials(env).secret)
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

const matches = (value: string | null, expected: string) => {
  const encoder = new TextEncoder();
  const given = encoder.encode(value ?? "");
  return (
    given.length === expected.length &&
    timingSafeEqual(given, encoder.encode(expected))
  );
};

export const signIn = (env: FactoryWorkerEnv) => {
  const verifier = randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    client_id: credentials(env).id,
    response_type: "code",
    redirect_uri: env.FACTORY_ORIGIN + CALLBACK,
    scope: "org:read",
    state: sign(env, "login", verifier),
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  return redirect(
    `https://sentry.io/oauth/authorize/?${params.toString()}`,
    setCookie(LOGIN, verifier, 600)
  );
};

export const callback = async (req: Request, env: FactoryWorkerEnv) => {
  const params = new URL(req.url).searchParams;
  const verifier = cookie(req, LOGIN);
  const code = params.get("code");
  const clear = setCookie(LOGIN, "", 0);
  const denied = () => redirect("/?notice=denied", clear);
  if (
    !hasText(verifier) ||
    !hasText(code) ||
    !matches(params.get("state"), sign(env, "login", verifier))
  ) {
    return denied();
  }

  const response = await fetch("https://sentry.io/oauth/token/", {
    method: "POST",
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
    body: new URLSearchParams({
      client_id: credentials(env).id,
      client_secret: credentials(env).secret,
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
  if (!hasText(access_token) || user?.id !== env.FACTORY_OPERATOR_ID) {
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
  const organization = org.ok ? await org.json<{ slug: string }>() : null;
  if (organization?.slug !== factoryConfig.sentryOrg) {
    return denied();
  }

  const session = `${Date.now() + HOUR * 1000}.${randomBytes(24).toString("base64url")}`;
  const result = redirect("/", clear);
  result.headers.append(
    "set-cookie",
    setCookie(SESSION, `${session}.${sign(env, "session", session)}`, HOUR)
  );
  return result;
};

// sentry-manual-end

export const signOut = () => redirect("/", setCookie(SESSION, "", 0));

/** The manifest callback must return to the same signed-in browser that started it. */
export const githubState = (
  req: Request,
  env: FactoryWorkerEnv
): string | undefined => {
  const session = cookie(req, SESSION);
  const [expires, nonce, mac] = session?.split(".") ?? [];
  return hasText(session) &&
    signInConfigured(env) &&
    hasText(nonce) &&
    hasText(mac) &&
    Number(expires) > Date.now() &&
    matches(mac, sign(env, "session", `${expires}.${nonce}`))
    ? sign(env, "github", session)
    : undefined;
};
