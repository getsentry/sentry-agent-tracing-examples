// Creates the factory's GitHub App from a manifest: serves one local page with a button that
// sends you to GitHub with everything filled in, then saves the App's id and private key in
// ~/.config/coding-factory/github-app.json (readable only by you) and sends you on to install it.
//
//   node scripts/create-github-app.mjs <repo, such as getsentry/coding-factory-fixture>
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const repo = process.argv[2];
if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? "")) {
  throw new Error("usage: node scripts/create-github-app.mjs <owner>/<repo>");
}
const out = join(homedir(), ".config/coding-factory/github-app.json");
if (existsSync(out)) {
  throw new Error(`${out} already exists; move it away to make another App`);
}
const port = Number(process.env.PORT ?? 47831);
const origin = `http://127.0.0.1:${port}`;
const state = randomBytes(24).toString("hex");

const target = await fetch(`https://api.github.com/repos/${repo}`).then((response) => {
  if (!response.ok) throw new Error(`GitHub repo ${repo}: HTTP ${response.status}`);
  return response.json();
});

const manifest = {
  name: "Sergical coding factory",
  url: "https://github.com/getsentry/sentry-agent-tracing-examples",
  redirect_url: `${origin}/created`,
  // Each stage has its own repository webhook, so the App's one webhook stays off.
  hook_attributes: { url: "https://factory.sentry.new/api/webhooks/github", active: false },
  // Only a public App can be installed on an account other than its owner's.
  public: true,
  default_permissions: { contents: "write", pull_requests: "write", checks: "read", metadata: "read" },
  default_events: [],
};

const escape = (text) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const page = (body) => `<!doctype html><meta charset="utf-8"><title>Coding factory: GitHub App</title>
<style>body{font:17px/1.5 system-ui;max-width:36rem;margin:12vh auto;padding:0 1rem}button{font:inherit;font-weight:600;padding:.6rem 1.2rem;border:0;border-radius:8px;background:#1f883d;color:#fff;cursor:pointer}</style>${body}`;

createServer(async (request, response) => {
  const url = new URL(request.url, origin);
  const send = (status, body) => response.writeHead(status, { "content-type": "text/html" }).end(page(body));
  if (request.headers.host !== `127.0.0.1:${port}` || request.method !== "GET") {
    return send(404, "<p>Not found</p>");
  }
  if (url.pathname === "/") {
    return send(200, `<h1>Create the factory's GitHub App</h1>
<p>It will be able to push code and open pull requests, and read checks, only on <b>${escape(repo)}</b>.</p>
<ol><li>Click the button, then <b>Create GitHub App</b> on GitHub.</li><li>On the next page, check that only <b>${escape(repo)}</b> is selected, then click <b>Install</b>.</li></ol>
<form method="post" action="https://github.com/settings/apps/new?state=${state}"><input type="hidden" name="manifest" value="${escape(JSON.stringify(manifest))}"><button>Continue to GitHub</button></form>`);
  }
  const given = Buffer.from(url.searchParams.get("state") ?? "");
  if (url.pathname !== "/created" || given.length !== state.length || !timingSafeEqual(given, Buffer.from(state))) {
    return send(404, "<p>Not found</p>");
  }
  const code = url.searchParams.get("code") ?? "";
  const created = await fetch(`https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`, {
    method: "POST",
    headers: { accept: "application/vnd.github+json" },
  });
  if (!created.ok) {
    return send(502, `<p>GitHub answered HTTP ${created.status}. Go back and try again.</p>`);
  }
  const app = await created.json();
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify({ appId: String(app.id), slug: app.slug, privateKey: app.pem }), { mode: 0o600, flag: "wx" });
  console.log(`created ${app.slug} (id ${app.id}); saved ${out}`);
  const install = new URL(`https://github.com/apps/${app.slug}/installations/new/permissions`);
  install.searchParams.set("target_id", String(target.owner.id));
  install.searchParams.append("repository_ids[]", String(target.id));
  response.writeHead(302, { location: install.href }).end();
  // The App exists and its key is saved; nothing is left to serve.
  setTimeout(() => process.exit(0), 1000);
}).listen(port, "127.0.0.1", () => console.log(`open ${origin}`));
