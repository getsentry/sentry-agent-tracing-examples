import * as Option from "effect/Option";

import { readLimited } from "../adapters/webhook-request.ts";
import {
  DEFAULT_GITHUB_API_BASE_URL,
  DEFAULT_SENTRY_API_BASE_URL,
} from "../core/factory-env.ts";
import { FactoryScreenSchema } from "../core/factory-screen.ts";
import type { FactoryScreen, TicketRow } from "../core/factory-screen.ts";
import { githubManifest } from "../core/github-manifest.ts";
import { hasText, nonEmpty } from "../core/text.ts";
import { decodeControl } from "../core/ticket-control.ts";
import {
  callback as finishSignIn,
  githubState,
  redirect,
  signIn,
  signInConfigured,
  signOut,
} from "./sign-in.ts";
import {
  configuredStage,
  factoryConfig,
  factoryReposOf,
  gitHubApiOf,
  setupStateOf,
  stageOf,
  watchedProjectsOf,
} from "./stage.ts";
import type { TicketView } from "./ticket-object.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

const GITHUB_CALLBACK = "/api/factory/github";
const PAGE_SIZE = 20;
const canSave = (env: FactoryWorkerEnv) =>
  (env.FACTORY_ENCRYPTION_KEY?.length ?? 0) >= 32;

const row = (view: TicketView): TicketRow => {
  // When a PR closes the machine keeps its identity for late GitHub deliveries.
  const [repo, number] = view.lastPull?.split(":") ?? [];
  const closed = ["merged", "resolved", "abandoned"].includes(view.state);
  const visiblePull = () => {
    if (hasText(view.targetRepo) && view.prNumber !== undefined) {
      return { repo: view.targetRepo, number: view.prNumber };
    }
    return closed && hasText(repo) && Number(number)
      ? { repo, number: Number(number), previous: true }
      : undefined;
  };
  const pull = visiblePull();
  const loop = hasText(view.meta.loop)
    ? factoryConfig.loops[view.meta.loop]
    : undefined;
  const forge = loop?.forge;
  const project = view.meta.projectSlug;
  const remaining =
    (view.meta.activityCount ?? 0) - (view.meta.activity?.length ?? 0);
  return {
    key: view.ticketKey,
    before: remaining > 0 ? remaining + 1 : undefined,
    verification: view.meta.verification,
    missing: view.meta.missing,
    sourceWarning: view.meta.sourceWarning,
    project:
      hasText(project) && loop?.source.kind === "custom"
        ? `${loop.source.name}/${project}`
        : project,
    activity: view.meta.activity ?? [],
    issueUrl: view.meta.issueUrl,
    title: view.meta.title ?? view.ticketKey,
    attempt: view.attempt,
    state: view.state,
    revision: view.revision,
    spendMicros: view.spendMicros,
    budgetMicros: view.budgetMicros,
    budgetSpentMicros: view.budgetSpentMicros,
    phase: view.phase,
    monitor: view.meta.monitor,
    goal: view.goal,
    step: view.step,
    reason: view.stuckReason,
    pull:
      pull && forge?.kind === "custom"
        ? { ...pull, url: forge.pullUrl(pull.repo, pull.number) }
        : pull,
  };
};

const screen = async (
  env: FactoryWorkerEnv,
  state: string,
  page: number
): Promise<FactoryScreen> => {
  const stage = {
    stage: stageOf(env),
    org: factoryConfig.sentryOrg,
    team: env.FACTORY_TEAM_SLUG,
    repos: [...factoryReposOf(env)],
    projects: [...watchedProjectsOf(env).slugs],
  };
  const setup = setupStateOf(env).kind;
  if (setup !== "ready") {
    const base = {
      ...stage,
      integration: env.SENTRY_INTEGRATION_SLUG,
    };
    if (!canSave(env)) {
      return FactoryScreenSchema.cases.Setup.make({
        ...base,
        step: "missing_key",
      });
    }
    if (setup === "needs_sentry") {
      return FactoryScreenSchema.cases.Setup.make({ ...base, step: "sentry" });
    }
    const { github } = await env.SETUP.getByName("setup").credentials();
    if (github) {
      return FactoryScreenSchema.cases.Setup.make({
        ...base,
        step: "install",
        app: github.slug,
      });
    }
    return FactoryScreenSchema.cases.Setup.make({
      ...base,
      step: "github",
      state,
      manifest: JSON.stringify(
        githubManifest(env.FACTORY_ORIGIN, GITHUB_CALLBACK)
      ),
    });
  }

  const otherProjects = Object.values(factoryConfig.loops).flatMap(
    ({ source }) =>
      source.kind === "custom"
        ? source.projects.map((project) => `${source.name}/${project}`)
        : []
  );
  const capacity = env.CAPACITY.getByName("capacity");
  const { ticketKeys, total, ...limits } = await capacity.view(page, PAGE_SIZE);
  const tickets = await Promise.all(
    ticketKeys.map(async (key) => row(await env.TICKET.getByName(key).view()))
  );
  return FactoryScreenSchema.cases.Floor.make({
    ...stage,
    modelRoute: env.FACTORY_MODEL_ROUTE ?? "openrouter",
    capacity: limits,
    tickets,
    projects: [...stage.projects, ...otherProjects],
    total,
    page,
    pages: Math.ceil(total / PAGE_SIZE),
  });
};

const createApp = async (
  env: FactoryWorkerEnv,
  params: URLSearchParams,
  state: string
) => {
  const code = params.get("code");
  if (!hasText(code) || params.get("state") !== state) {
    return redirect("/?notice=github");
  }
  const setup = env.SETUP.getByName("setup");
  const existing = await setup.credentials();
  if (existing.github) {
    return redirect("/");
  }
  const baseUrl =
    nonEmpty(env.GITHUB_API_BASE_URL) ?? DEFAULT_GITHUB_API_BASE_URL;
  const response = await fetch(
    `${baseUrl}/app-manifests/${encodeURIComponent(code)}/conversions`,
    {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "coding-factory",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    }
  );
  if (!response.ok) {
    return redirect("/?notice=github");
  }
  const { id, slug, pem } = await response.json<{
    id: number;
    slug: string;
    pem: string;
  }>();
  if (!Number.isSafeInteger(id) || !slug || !pem) {
    return redirect("/?notice=github");
  }
  await setup.created({ id: String(id), slug, pem });
  return redirect("/");
};

const checkInstallation = async (env: FactoryWorkerEnv) => {
  const setup = env.SETUP.getByName("setup");
  const { github } = await setup.credentials();
  if (!github) {
    return redirect("/");
  }
  const api = gitHubApiOf({
    ...env,
    GITHUB_APP_ID: github.id,
    GITHUB_APP_PRIVATE_KEY: github.pem,
  });
  try {
    await Promise.all(
      [...factoryReposOf(env)].map((repo) => api.defaultBranch(repo))
    );
  } catch {
    return redirect("/?notice=installation");
  }
  await setup.installed(github.id);
  return redirect("/");
};

// Check the scopes and project access without writing to an issue or returning the token.
// sentry-manual: factory-sign-in
const invalid = () => redirect("/?notice=token");

const connectSentry = async (env: FactoryWorkerEnv, token: string) => {
  if (!token || /\s/u.test(token)) {
    return invalid();
  }
  const baseUrl =
    nonEmpty(env.SENTRY_API_BASE_URL) ?? DEFAULT_SENTRY_API_BASE_URL;
  const get = (path: string) =>
    fetch(`${baseUrl}/${path}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
      redirect: "manual",
    });
  const auth = await get("");
  if (!auth.ok) {
    return invalid();
  }
  // Legacy personal and integration tokens can have the same format and scopes.
  // Only the integration's proxy user should ever post the factory's own notes.
  const identity = await auth.json<{
    user?: { email?: string };
    auth?: { scopes?: string[] };
  }>();
  if (identity.user?.email?.endsWith("@proxy-user.sentry.io") !== true) {
    return invalid();
  }
  const scopes = identity.auth?.scopes ?? [];
  const needed = ["event:read", "org:read", "project:read"];
  if (stageOf(env) === "prod") {
    needed.push("event:write", "team:read");
  }
  if (!needed.every((scope) => scopes.includes(scope))) {
    return invalid();
  }
  // Never retain a personal deployment token or a write token in a preview.
  const allowed = new Set([...needed, "team:read", "member:read"]);
  if (scopes.some((scope) => !allowed.has(scope))) {
    return invalid();
  }
  const projects = await Promise.all(
    [...watchedProjectsOf(env).slugs].map(async (slug) => {
      const project = await get(`projects/${factoryConfig.sentryOrg}/${slug}/`);
      await project.body?.cancel();
      return project.ok;
    })
  );
  if (projects.includes(false)) {
    return invalid();
  }
  await env.SETUP.getByName("setup").connected(token);
  return redirect("/");
};

// sentry-manual-end

const missing = () => new Response(null, { status: 404 });
const readPage = async (env: FactoryWorkerEnv, url: URL, state: string) => {
  const path = url.pathname;
  const setup = setupStateOf(env).kind;

  if (path === "/api/factory") {
    const page = Number(url.searchParams.get("page"));
    return Response.json(
      await screen(
        env,
        state,
        Number.isSafeInteger(page) && page > 0 ? page : 0
      )
    );
  }
  if (path === "/api/factory/activity" && setup === "ready") {
    const key = url.searchParams.get("ticket");
    const before = Number(url.searchParams.get("before"));
    if (
      !hasText(key) ||
      key.length > 256 ||
      !Number.isSafeInteger(before) ||
      before < 2
    ) {
      return missing();
    }
    return Response.json(
      await env.TICKET.getByName(key).activityBefore(before)
    );
  }
  if (
    path === GITHUB_CALLBACK &&
    setup === "needs_github_app" &&
    canSave(env)
  ) {
    return await createApp(env, url.searchParams, state);
  }
  return missing();
};
const submitForm = async (
  req: Request,
  env: FactoryWorkerEnv,
  path: string
) => {
  const setup = setupStateOf(env).kind;
  if (
    req.method !== "POST" ||
    req.headers
      .get("content-type")
      ?.startsWith("application/x-www-form-urlencoded") !== true
  ) {
    return missing();
  }
  const bytes = await readLimited(req, 16_384);
  if (!bytes) {
    return new Response(null, { status: 413 });
  }
  const form = new URLSearchParams(new TextDecoder().decode(bytes));
  if (setup === "ready" && path === "/api/factory/control") {
    const control = decodeControl({
      ticket: form.get("ticket"),
      revision: form.get("revision"),
      action: form.get("action"),
      hint: nonEmpty(form.get("hint")?.trim()),
    });
    if (Option.isNone(control)) {
      return new Response(null, { status: 400 });
    }
    const command = control.value;
    const applied = await env.TICKET.getByName(command.ticket).control(command);
    const back = new URLSearchParams({ ticket: command.ticket });
    const page = form.get("page");
    if (hasText(page) && /^[1-9]\d*$/u.test(page)) {
      back.set("page", page);
    }
    if (!applied) {
      back.set("notice", "changed");
    }
    return redirect(`/?${back.toString()}`);
  }
  if (setup === "needs_github_app" && path === "/api/factory/installed") {
    return await checkInstallation(env);
  }
  if (
    setup === "needs_sentry" &&
    path === "/api/factory/connect" &&
    canSave(env)
  ) {
    return await connectSentry(env, form.get("token")?.trim() ?? "");
  }
  return missing();
};

const route = async (
  req: Request,
  bindings: FactoryWorkerEnv
): Promise<Response> => {
  const url = new URL(req.url);
  const path = url.pathname;

  if (url.origin !== bindings.FACTORY_ORIGIN) {
    return missing();
  }
  const configured = signInConfigured(bindings);
  const state = githubState(req, bindings);
  if (req.method === "GET") {
    if (path === "/api/factory/sign-in" && configured) {
      return signIn(bindings);
    }
    if (path === "/api/factory/callback" && configured) {
      return await finishSignIn(req, bindings);
    }
    if (path === "/api/factory" && !hasText(state)) {
      return Response.json(
        FactoryScreenSchema.cases.SignedOut.make({ configured })
      );
    }
  }
  if (!hasText(state)) {
    return req.headers.get("sec-fetch-mode") === "navigate"
      ? redirect("/?notice=expired")
      : new Response(null, { status: 401 });
  }
  if (req.method === "POST") {
    if (req.headers.get("origin") !== url.origin) {
      return new Response(null, { status: 403 });
    }
    if (path === "/api/factory/sign-out") {
      return signOut();
    }
  }

  const env = await configuredStage(bindings);
  if (req.method === "GET") {
    return await readPage(env, url, state);
  }
  return await submitForm(req, env, path);
};
export const factoryUi = async (req: Request, env: FactoryWorkerEnv) => {
  // Never reflect a provider response or credential in a failure page.
  const result = await route(req, env).catch(() =>
    new URL(req.url).pathname === "/api/factory"
      ? new Response(null, { status: 503 })
      : redirect("/?notice=unavailable")
  );
  result.headers.set("cache-control", "no-store");
  result.headers.set("referrer-policy", "no-referrer");
  result.headers.set("x-frame-options", "DENY");
  return result;
};
