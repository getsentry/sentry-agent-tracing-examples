// The only way out of a ticket's sandbox (PRD 13). The container has no internet access;
// requests to the two hosts below come here instead. Git gets the GitHub App's token added
// here, so the sandbox never holds one, and may push only the ticket's branch.
import { WorkerEntrypoint } from "cloudflare:workers";

import { pushesOnlyBranch } from "../adapters/git-receive-pack.ts";
import { readLimited } from "../adapters/webhook-request.ts";
import { hasText } from "../core/text.ts";
import { configuredStage, gitHubApiOf } from "./stage.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

/** Where the sandbox's git remote points. It exists only as a route to this entrypoint. */
export const GIT_PROXY_HOST = "git.factory.internal";
/** Package installs, read-only. */
export const NPM_REGISTRY_HOST = "registry.npmjs.org";

/** A ticket's push is a commit or two; this leaves room for a lockfile. */
const MAX_PUSH_BYTES = 20 * 1024 * 1024;

/** The ticket's repository and branch, set by its Sandbox object and not by the sandbox. */
export interface SandboxEgressProps {
  readonly repo: string;
  readonly branch: string;
}

export class SandboxEgress extends WorkerEntrypoint<
  FactoryWorkerEnv,
  SandboxEgressProps
> {
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname === GIT_PROXY_HOST) {
      return await this.#git(request, url);
    }
    if (
      url.hostname === NPM_REGISTRY_HOST &&
      (request.method === "GET" || request.method === "HEAD")
    ) {
      return await fetch(
        `https://${NPM_REGISTRY_HOST}${url.pathname}${url.search}`,
        {
          method: request.method,
          headers: copied(request.headers, ["accept", "if-none-match"]),
        }
      );
    }
    return refused(`${request.method} ${url.hostname}`);
  }

  async #git(request: Request, url: URL): Promise<Response> {
    const { repo, branch } = this.ctx.props;
    const path = url.pathname.startsWith(`/${repo}.git/`)
      ? url.pathname.slice(`/${repo}.git/`.length)
      : undefined;
    const service = url.searchParams.get("service") ?? "";
    let body: Uint8Array | ReadableStream | null = null;
    if (
      request.method === "GET" &&
      path === "info/refs" &&
      /^git-(?:upload|receive)-pack$/u.test(service)
    ) {
      // Lists the repository's refs, before a fetch or a push.
    } else if (request.method === "POST" && path === "git-upload-pack") {
      ({ body } = request);
    } else if (request.method === "POST" && path === "git-receive-pack") {
      const push = await readLimited(request, MAX_PUSH_BYTES);
      if (
        !push ||
        request.headers.has("content-encoding") ||
        !pushesOnlyBranch(push, branch)
      ) {
        return refused(`push to anything but ${branch}`);
      }
      body = push;
    } else {
      return refused(`${request.method} ${url.pathname}`);
    }
    const token = await gitHubApiOf(await configuredStage(this.env)).repoToken(
      repo
    );
    const headers = copied(request.headers, [
      "accept",
      "content-type",
      "content-encoding",
      "git-protocol",
      "user-agent",
    ]);
    headers.set("authorization", `Basic ${btoa(`x-access-token:${token}`)}`);
    const target = `https://github.com/${repo}.git/${path}${path === "info/refs" ? `?service=${service}` : ""}`;
    return await fetch(target, {
      method: request.method,
      headers,
      body,
      redirect: "manual",
    });
  }
}

const copied = (headers: Headers, names: readonly string[]): Headers => {
  const kept = new Headers();
  for (const name of names) {
    const value = headers.get(name);
    if (hasText(value)) {
      kept.set(name, value);
    }
  }
  return kept;
};

const refused = (what: string): Response =>
  new Response(`The sandbox may not do this: ${what}\n`, {
    status: 403,
  });
