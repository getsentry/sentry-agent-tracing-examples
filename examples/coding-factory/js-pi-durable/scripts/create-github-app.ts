import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { homedir } from "node:os";
import path from "node:path";

import { z } from "zod";

// Creates the factory's GitHub App from a manifest: serves one local page with a button that
// sends you to GitHub with everything filled in, then saves the App's id and private key in
// ~/.config/coding-factory/github-app.json (readable only by you) and sends you on to install it.
//
//   node scripts/create-github-app.ts <repo, such as getsentry/coding-factory-fixture>
import factory, { hosting } from "../factory.config.ts";
import { deployment } from "../infra/deployment.ts";
import { githubManifest } from "../src/core/github-manifest.ts";

const repo = process.argv[2] ?? "";
if (!/^[\w.-]+\/[\w.-]+$/u.test(repo)) {
  throw new Error("usage: node scripts/create-github-app.ts <owner>/<repo>");
}
const out = path.join(homedir(), ".config/coding-factory/github-app.json");
if (existsSync(out)) {
  throw new Error(`${out} already exists; move it away to make another App`);
}
const port = Number(process.env.PORT ?? 47_831);
const origin = `http://127.0.0.1:${port}`;
const state = randomBytes(24).toString("hex");

const repoResponse = await fetch(`https://api.github.com/repos/${repo}`);
if (!repoResponse.ok) {
  throw new Error(`GitHub repo ${repo}: HTTP ${repoResponse.status}`);
}
const target = z
  .object({ id: z.number(), owner: z.object({ id: z.number() }) })
  .parse(await repoResponse.json());
const manifest = {
  ...githubManifest(deployment(factory, hosting, "prod").origin, "/created"),
  redirect_url: `${origin}/created`,
  name: `Coding factory ${factory.sentryOrg}`,
};

const escapeHtml = (text: string) =>
  text.replaceAll(/[&<>"']/gu, (char) => `&#${char.codePointAt(0) ?? 0};`);
const page = (
  body: string
) => `<!doctype html><meta charset="utf-8"><title>Coding factory: GitHub App</title>
<style>body{font:17px/1.5 system-ui;max-width:36rem;margin:12vh auto;padding:0 1rem}button{font:inherit;font-weight:600;padding:.6rem 1.2rem;border:0;border-radius:8px;background:#1f883d;color:#fff;cursor:pointer}</style>${body}`;

const handle = async (request: IncomingMessage, response: ServerResponse) => {
  const url = new URL(request.url ?? "/", origin);
  const send = (status: number, body: string) => {
    response.writeHead(status, { "content-type": "text/html" }).end(page(body));
  };
  if (
    request.headers.host !== `127.0.0.1:${port}` ||
    request.method !== "GET"
  ) {
    send(404, "<p>Not found</p>");
    return;
  }
  if (url.pathname === "/") {
    send(
      200,
      `<h1>Create the factory's GitHub App</h1>
<p>It will be able to push code and open pull requests, and read checks, only on <b>${escapeHtml(repo)}</b>.</p>
<ol><li>Click the button, then <b>Create GitHub App</b> on GitHub.</li><li>On the next page, check that only <b>${escapeHtml(repo)}</b> is selected, then click <b>Install</b>.</li></ol>
<form method="post" action="https://github.com/settings/apps/new?state=${state}"><input type="hidden" name="manifest" value="${escapeHtml(JSON.stringify(manifest))}"><button>Continue to GitHub</button></form>`
    );
    return;
  }
  const encoder = new TextEncoder();
  const given = encoder.encode(url.searchParams.get("state") ?? "");
  if (
    url.pathname !== "/created" ||
    given.length !== state.length ||
    !timingSafeEqual(given, encoder.encode(state))
  ) {
    send(404, "<p>Not found</p>");
    return;
  }
  const code = url.searchParams.get("code") ?? "";
  const created = await fetch(
    `https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`,
    {
      method: "POST",
      headers: { accept: "application/vnd.github+json" },
    }
  );
  if (!created.ok) {
    send(
      502,
      `<p>GitHub answered HTTP ${created.status}. Go back and try again.</p>`
    );
    return;
  }
  const app = z
    .object({ id: z.number(), slug: z.string(), pem: z.string() })
    .parse(await created.json());
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(
    out,
    JSON.stringify({
      appId: String(app.id),
      slug: app.slug,
      privateKey: app.pem,
    }),
    { mode: 0o600, flag: "wx" }
  );
  console.log(`created ${app.slug} (id ${app.id}); saved ${out}`);
  const install = new URL(
    `https://github.com/apps/${app.slug}/installations/new/permissions`
  );
  install.searchParams.set("target_id", String(target.owner.id));
  install.searchParams.append("repository_ids[]", String(target.id));
  response.writeHead(302, { location: install.href }).end();
  // The App exists and its key is saved; nothing is left to serve.
  setTimeout(() => {
    process.exit(0);
  }, 1000);
};
createServer((request, response) => {
  void handle(request, response);
}).listen(port, "127.0.0.1", () => {
  console.log(`open ${origin}`);
});
