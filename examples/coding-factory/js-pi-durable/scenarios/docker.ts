import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";

import type { Request } from "miniflare";
import { Response, WebSocket, WebSocketPair } from "miniflare";
import { z } from "zod";

import { nonEmpty, hasText } from "../src/core/text.ts";

export const repo = "getsentry/coding-factory-fixture";
const docker = (...args: string[]) =>
  execFileSync("docker", args, { encoding: "utf-8" }).trim();

// A volume preserves the bare remote and any test hooks. The checkout dies with the container.
// No host filesystem, network, provider credentials or Docker socket inside it.
export class Docker {
  readonly name = `factory-${randomUUID()}`;
  // Built before the local Worker starts, because the Worker drops its connection if Node is blocked for about 20 seconds.
  readonly image =
    nonEmpty(process.env.FACTORY_SANDBOX_IMAGE) ??
    docker("build", "--platform", "linux/amd64", "--quiet", "container");
  readonly github: string;
  readonly rejectFirstCommit: boolean;
  running = false;
  initialized = false;
  volume = false;
  pushes: string[] = [];

  constructor(github: string, rejectFirstCommit: boolean) {
    this.github = `${github}/repos/${repo}`;
    this.rejectFirstCommit = rejectFirstCommit;
  }

  start() {
    if (this.running) {
      return;
    }
    docker(
      "run",
      "-d",
      "--rm",
      "--name",
      this.name,
      "--platform",
      "linux/amd64",
      "--network",
      "none",
      "-v",
      `${this.name}:/remote`,
      "-e",
      "GIT_CONFIG_COUNT=1",
      "-e",
      "GIT_CONFIG_KEY_0=url.file:///remote/.insteadOf",
      "-e",
      "GIT_CONFIG_VALUE_0=http://git.factory.internal/",
      this.image
    );
    this.running = true;
    this.volume = true;
    if (!this.initialized) {
      docker("cp", "scenarios/fixture", `${this.name}:/seed`);
      docker(
        "exec",
        this.name,
        "sh",
        "-ec",
        `
        chown -R root:root /seed && cd /seed && git init -q -b main && git add .
        git -c user.name=Fixture -c user.email=fixture@example.com commit -qm baseline
        git tag baseline
        git clone -q --bare . /remote/${repo}.git`
      );
      if (this.rejectFirstCommit) {
        docker(
          "exec",
          this.name,
          "sh",
          "-ec",
          `
          mkdir /remote/hooks
          git config --global core.hooksPath /remote/hooks
          printf '%s\\n' '#!/bin/sh' 'mv "$0" "$0.rejected"' 'echo "Pre-commit check unavailable. Retry the commit." >&2' 'exit 1' > /remote/hooks/pre-commit
          chmod +x /remote/hooks/pre-commit`
        );
      }
      this.initialized = true;
    }
  }

  stop() {
    if (this.running) {
      docker("rm", "-f", this.name);
    }
    this.running = false;
  }

  close() {
    this.stop();
    if (this.volume) {
      docker("volume", "rm", this.name);
    }
  }

  async api(path: string, method = "GET", body?: unknown) {
    const response = await fetch(this.github + path, {
      method,
      body: JSON.stringify(body),
      headers: {
        authorization: "Bearer ghp_factory",
        "content-type": "application/json",
      },
    });
    const text = await response.text();
    assert.ok(
      response.ok,
      `${method} ${path}: ${response.status} ${text.slice(0, 150)}`
    );
    const data: unknown = text ? JSON.parse(text) : null;
    return data;
  }

  // Run the proposed tests against both versions, independently of the model's verdict.
  // Asynchronous for the same reason as the early image build above.
  async checkFix() {
    this.start();
    if (this.rejectFirstCommit) {
      docker(
        "exec",
        this.name,
        "sh",
        "-ec",
        'test -f /remote/hooks/pre-commit.rejected || { echo "The first commit was never rejected" >&2; exit 1; }'
      );
    }
    const head = this.pushes.at(-1);
    assert.ok(hasText(head));
    const script = `
      git clone -q /remote/${repo}.git /check && cd /check
      git checkout -q --detach ${head}
      node --test
      git checkout baseline -- src/books.ts
      if node --test; then echo "The test missed the original defect" >&2; exit 1; fi
    `;
    const check = spawn("docker", ["exec", this.name, "sh", "-ec", script], {
      stdio: ["ignore", "ignore", "inherit"],
    });
    await once(check, "exit");
    assert.equal(check.exitCode, 0);
    this.stop();
  }

  git(...args: string[]) {
    return docker(
      "exec",
      this.name,
      "git",
      "-C",
      `/remote/${repo}.git`,
      ...args
    );
  }

  // The GitHub emulator speaks REST only. Publish exactly the tree that git
  // accepted on the bare remote, then move the emulator's corresponding ref.
  async publish(refspec: string) {
    const [sha, ref] = refspec.split(":");
    assert.ok(
      hasText(sha) && hasText(ref) && this.git("rev-parse", ref) === sha
    );
    const shaBody = z.object({ sha: z.string() });
    const parent = z
      .object({ object: shaBody })
      .parse(
        await this.api(
          `/git/ref/${this.pushes.length ? ref.slice(5) : "heads/main"}`
        )
      );
    const tree = this.git("ls-tree", "-r", "--name-only", sha)
      .split("\n")
      .map((path) => ({
        path,
        mode: "100644",
        type: "blob",
        content: `${this.git("show", `${sha}:${path}`)}\n`,
      }));
    const snapshot = shaBody.parse(
      await this.api("/git/trees", "POST", { tree })
    );
    const commit = shaBody.parse(
      await this.api("/git/commits", "POST", {
        tree: snapshot.sha,
        message: this.git("show", "-s", "--format=%s", sha),
        parents: [parent.object.sha],
      })
    );
    const update = this.pushes.length > 0;
    await this.api(
      update ? `/git/refs/${ref.slice(5)}` : "/git/refs",
      update ? "PATCH" : "POST",
      update ? { sha: commit.sha } : { sha: commit.sha, ref }
    );
    this.pushes.push(sha);
  }

  async handle(request: Request) {
    const url = new URL(request.url);
    if (url.pathname === "/stop") {
      this.stop();
      return new Response(null);
    }
    this.start();
    if (url.pathname === "/exec") {
      const argv = z.array(z.string()).parse(await request.json());
      const result = spawnSync("docker", ["exec", this.name, ...argv], {
        encoding: "utf-8",
      });
      const output = result.stdout + result.stderr;
      if (result.status === 0 && argv[0] === "git" && argv[3] === "push") {
        const refspec = argv.at(-1);
        assert.ok(hasText(refspec));
        await this.publish(refspec);
      }
      return Response.json({ exitCode: result.status, output });
    }
    const token = url.searchParams.get("daemonToken");
    assert.ok(hasText(token) && /^[0-9a-f]+$/u.test(token));
    const daemon = spawn("docker", [
      "exec",
      "-i",
      this.name,
      "pi-env",
      "serve",
      "--token",
      token,
    ]);
    const { 0: client, 1: socket } = new WebSocketPair();
    socket.accept();
    // Stopping a container can close the pipe before pi's last frame arrives.
    // Report a transport failure to pi just as the deployed relay does.
    const open = () => socket.readyState === WebSocket.READY_STATE_OPEN;
    daemon.stdin.on("error", () => {
      if (open()) {
        socket.close(1011, "stdin closed");
      }
    });
    socket.addEventListener("message", ({ data }) => {
      if (daemon.stdin.writable) {
        daemon.stdin.write(
          typeof data === "string" ? data : new Uint8Array(data)
        );
      }
    });
    socket.addEventListener("close", () => {
      daemon.stdin.end();
    });
    daemon.stdout.on("data", (chunk: Uint8Array) => {
      if (open()) {
        socket.send(new Uint8Array(chunk));
      }
    });
    daemon.stderr.on("data", (chunk: Uint8Array) => {
      if (open()) {
        socket.send(new TextDecoder().decode(chunk));
      }
    });
    daemon.on("close", () => {
      if (open()) {
        socket.close();
      }
    });
    return new Response(null, { status: 101, webSocket: client });
  }
}
