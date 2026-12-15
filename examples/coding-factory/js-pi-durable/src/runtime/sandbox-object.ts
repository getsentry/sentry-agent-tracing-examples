import { DurableObject } from "cloudflare:workers";

import { REPO_DIR, REVIEW_DIR } from "../agents/roles.ts";
// One Sandbox Durable Object per ticket key, with its Container (PRD 6.4, 9.3): the ticket's
// checkout, where the fixer edits and tests and the reviewer reads. pi-env's daemon runs in the
// container; the agent objects reach it over a WebSocket this object relays to the daemon's
// stdin and stdout, so pi-durable's RemoteExecutionEnv works without SSH or an open port.
import type { PrepareSandboxInput } from "../seams/sandbox-runner.ts";
import { GIT_PROXY_HOST, NPM_REGISTRY_HOST } from "./sandbox-egress.ts";
import type { SandboxEgressProps } from "./sandbox-egress.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

const PI_ENV = "/usr/local/bin/pi-env";
/** The ticket's repository and branch, saved so a restarted container gets the same proxy. */
const TARGET_KEY = "target";
const decoder = new TextDecoder();

// A symbol lets the local Docker adapter supply exec without exposing a shell method over RPC.
export const sandboxExec = Symbol("sandboxExec");

export class SandboxObject extends DurableObject<FactoryWorkerEnv> {
  /**
   * Starts the container and checks the repository out on the ticket's branch. Safe to call
   * twice: an existing checkout is kept, so a resent command doesn't lose the fixer's work.
   * Git goes through the proxy in sandbox-egress.ts; the sandbox holds no token.
   */
  async prepare(input: PrepareSandboxInput): Promise<string> {
    if (
      !/^[\w.-]+\/[\w.-]+$/.test(input.repo) ||
      !/^[\w./-]+$/.test(input.branch)
    ) {
      throw new Error(`Refusing repo ${input.repo} or branch ${input.branch}`);
    }
    await this.ctx.storage.put(TARGET_KEY, {
      repo: input.repo,
      branch: input.branch,
    } satisfies SandboxEgressProps);
    const from = input.resumeBranch ? `origin/${input.branch}` : "HEAD";
    const script = [
      "set -eu",
      `if [ -d ${REPO_DIR}/.git ]; then git -C ${REPO_DIR} rev-parse HEAD; exit 0; fi`,
      `git clone --quiet http://${GIT_PROXY_HOST}/${input.repo}.git ${REPO_DIR}`,
      `cd ${REPO_DIR}`,
      `git config user.name "coding-factory" && git config user.email "coding-factory@users.noreply.github.com"`,
      `start=$(git rev-parse --verify --quiet ${from} || git rev-parse HEAD)`,
      `git checkout --quiet --no-track -B ${input.branch} "$start"`,
      "git rev-parse HEAD",
    ].join("\n");
    const result = await this[sandboxExec](["sh", "-c", script]);
    if (result.exitCode !== 0) {
      throw new Error(
        `Preparing the sandbox failed (${result.exitCode}): ${result.output.slice(-2000)}`
      );
    }
    return result.output.trim().split("\n").at(-1)!;
  }

  /**
   * Clones the fixer's checkout at `commitSha` into the reviewer's own directory, so tests and
   * commands the reviewer runs can't change the fixer's files. Kept if it's already there.
   */
  async prepareReview(commitSha: string): Promise<void> {
    if (!/^[0-9a-f]{40}$/.test(commitSha)) {
      throw new Error(`Refusing commit ${commitSha}`);
    }
    const script = [
      "set -eu",
      `if [ "$(git -C ${REVIEW_DIR} rev-parse HEAD 2>/dev/null)" = "${commitSha}" ]; then exit 0; fi`,
      `rm -rf ${REVIEW_DIR}`,
      // After a restart the fixer's checkout is gone, but the commit was pushed before its review.
      `if git -C ${REPO_DIR} cat-file -e ${commitSha}^{commit} 2>/dev/null; then from=${REPO_DIR}; else from=${await this.#remote()}; fi`,
      `git clone --quiet --no-hardlinks "$from" ${REVIEW_DIR}`,
      `git -C ${REVIEW_DIR} checkout --quiet --detach ${commitSha}`,
    ].join("\n");
    const result = await this[sandboxExec](["sh", "-c", script]);
    if (result.exitCode !== 0) {
      throw new Error(
        `Preparing the review checkout failed (${result.exitCode}): ${result.output.slice(-2000)}`
      );
    }
  }

  /** Only the proposed change crosses the runner boundary. Never scan a truncated patch. */
  async patch(commitSha: string): Promise<string> {
    if (!/^[0-9a-f]{40}$/.test(commitSha)) {
      throw new Error("Invalid patch commit");
    }
    const result = await this[sandboxExec]([
      "bash",
      "-o",
      "pipefail",
      "-c",
      `git -C ${REPO_DIR} diff --no-ext-diff --no-textconv origin/HEAD...${commitSha} | head -c 262145`,
    ]);
    if (new TextEncoder().encode(result.output).length > 262_144) {
      throw new Error("The proposed patch exceeds 256 KiB");
    }
    if (result.exitCode !== 0) {
      throw new Error("Could not read the proposed commit from the sandbox");
    }
    return result.output;
  }

  /**
   * Pushes a commit to the ticket's branch. False when the commit is neither in the sandbox, as
   * after a restart, nor on the branch already. A person's newer commit on the branch is never overwritten (the lease).
   */
  async push(commitSha: string): Promise<boolean> {
    if (!/^[0-9a-f]{40}$/.test(commitSha)) {
      throw new Error(`Refusing commit ${commitSha}`);
    }
    const target = await this.ctx.storage.get<SandboxEgressProps>(TARGET_KEY);
    if (!target) {
      return false;
    }
    const remote = `refs/heads/${target.branch}`;
    const has = await this[sandboxExec]([
      "git",
      "-C",
      REPO_DIR,
      "cat-file",
      "-e",
      `${commitSha}^{commit}`,
    ]);
    if (has.exitCode !== 0) {
      const listed = await this[sandboxExec]([
        "git",
        "ls-remote",
        await this.#remote(),
        remote,
      ]);
      if (listed.exitCode !== 0) {
        throw new Error(
          `Reading ${target.branch} failed (${listed.exitCode}): ${listed.output.slice(-2000)}`
        );
      }
      return listed.output.startsWith(commitSha);
    }
    const push = [
      "git",
      "-C",
      REPO_DIR,
      "push",
      "--quiet",
      `--force-with-lease=${remote}`,
      "origin",
      `${commitSha}:${remote}`,
    ];
    const result = await this[sandboxExec](push);
    if (result.exitCode !== 0) {
      throw new Error(
        `Pushing ${target.branch} failed (${result.exitCode}): ${result.output.slice(-2000)}`
      );
    }
    return true;
  }

  /** Stops the container; its checkout is gone with it. */
  async stop(): Promise<void> {
    const container = this.ctx.container;
    if (container?.running) {
      await container.destroy();
    }
  }

  /** Relays one pi-env daemon session over a WebSocket, for an agent object's execution environment. */
  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get("upgrade") !== "websocket") {
      return new Response("expected a WebSocket upgrade", { status: 426 });
    }
    const daemonToken = new URL(request.url).searchParams.get("daemonToken");
    if (!daemonToken || !/^[0-9a-f]+$/.test(daemonToken)) {
      return new Response("daemonToken must be hex", { status: 400 });
    }
    const process = await (
      await this.#container()
    ).exec([PI_ENV, "serve", "--token", daemonToken], {
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    server.accept();
    server.binaryType = "arraybuffer";
    const stdin = process.stdin!.getWriter();
    server.addEventListener("message", (event) => {
      const bytes =
        typeof event.data === "string"
          ? new TextEncoder().encode(event.data)
          : new Uint8Array(event.data);
      stdin.write(bytes).catch(() => server.close(1011, "stdin closed"));
    });
    server.addEventListener("close", () => {
      stdin.close().catch(() => undefined);
      process.kill();
    });
    const relay = async () => {
      await Promise.all([
        pump(process.stdout!, (chunk) => server.send(chunk)),
        pump(process.stderr!, (chunk) => server.send(decoder.decode(chunk))),
      ]);
      const code = await process.exitCode;
      server.close(1000, `pi-env exited with ${code}`);
    };
    this.ctx.waitUntil(
      relay().catch((error: unknown) =>
        server.close(1011, String(error).slice(0, 120))
      )
    );
    return new Response(null, { status: 101, webSocket: client });
  }

  async #remote(): Promise<string> {
    const target = await this.ctx.storage.get<SandboxEgressProps>(TARGET_KEY);
    if (!target) {
      throw new Error("The sandbox has no repository yet; prepare it first");
    }
    return `http://${GIT_PROXY_HOST}/${target.repo}.git`;
  }

  async #container(): Promise<Container> {
    const container = this.ctx.container;
    if (!container) {
      throw new Error("SandboxObject has no container binding");
    }
    if (!container.running) {
      const image = container.images.SandboxImage;
      if (!image) {
        throw new Error(
          `No SandboxImage image; found ${Object.keys(container.images).join(", ")}`
        );
      }
      const target = await this.ctx.storage.get<SandboxEgressProps>(TARGET_KEY);
      if (!target) {
        throw new Error("The sandbox has no repository yet; prepare it first");
      }
      const route = this.ctx.exports.SandboxEgress({ props: target });
      await container.interceptOutboundHttp(GIT_PROXY_HOST, route);
      await container.interceptOutboundHttps(NPM_REGISTRY_HOST, route);
      // No internet: only those two hosts, through sandbox-egress.ts.
      container.start({
        image,
        entrypoint: ["sleep", "infinity"],
        enableInternet: false,
        env: {
          NODE_EXTRA_CA_CERTS:
            "/etc/cloudflare/certs/cloudflare-containers-ca.crt",
        },
      });
    }
    return container;
  }

  protected async [sandboxExec](
    argv: string[]
  ): Promise<{ readonly exitCode: number; readonly output: string }> {
    const process = await (
      await this.#container()
    ).exec(argv, { stdout: "pipe", stderr: "pipe" });
    let output = "";
    await Promise.all([
      pump(process.stdout!, (chunk) => (output += decoder.decode(chunk))),
      pump(process.stderr!, (chunk) => (output += decoder.decode(chunk))),
    ]);
    return { exitCode: await process.exitCode, output };
  }
}

async function pump(
  stream: ReadableStream,
  onChunk: (chunk: Uint8Array) => void
): Promise<void> {
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      return;
    }
    onChunk(
      value instanceof Uint8Array ? value : new Uint8Array(value as ArrayBuffer)
    );
  }
}
