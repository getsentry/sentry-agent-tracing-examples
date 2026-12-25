// Past failure: deb8a2a. The emulated GitHub kept a pull request's head at the commit it was opened with, so
// the js-flue reviewer's second run (after the author pushes a fix) read the first push again.
// Expected: after a push to the pull request's branch, GET /pulls/1 names the new commit as its head.
// Uses the seed that examples/background/js-flue runs with and the same REST calls as its scenario driver.
// Run: node emulated-pull-request-follows-push.ts <checkoutRoot>
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const checker = path.join(path.resolve(process.argv[2] ?? ""), "tools/checker");
const { EmulateHarness } = await import(pathToFileURL(path.join(checker, "src/emulate/server.ts")).href);
const YAML = createRequire(path.join(checker, "package.json"))("yaml");
const seed = YAML.parse(
  fs.readFileSync(path.join(checker, "../../examples/background/js-flue/emulate.yaml"), "utf8"),
).github;

const harness = new EmulateHarness({ services: ["github"], github: seed });
await harness.start();

async function github(method: string, route: string, body?: unknown): Promise<any> {
  const res = await fetch(`${harness.githubBaseUrl}/repos/jane/storefront${route}`, {
    method,
    headers: { authorization: "Bearer ghp_emulate_jane", "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error(`${method} ${route} returned HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

async function push(parent: string, content: string): Promise<string> {
  const base = await github("GET", `/git/commits/${parent}`);
  const tree = await github("POST", "/git/trees", {
    base_tree: base.tree.sha,
    tree: [{ path: "src/cart.ts", mode: "100644", type: "blob", content }],
  });
  return (await github("POST", "/git/commits", { message: "Update the cart", tree: tree.sha, parents: [parent] })).sha;
}

let line = "";
let ok = false;
try {
  const main = (await github("GET", "/git/ref/heads/main")).object.sha;
  const first = await push(main, "export const total = 1;\n");
  await github("POST", "/git/refs", { ref: "refs/heads/fix-cart", sha: first });
  const pr = await github("POST", "/pulls", { title: "Fix the cart", head: "fix-cart", base: "main" });
  const second = await push(first, "export const total = 2;\n");
  await github("PATCH", "/git/refs/heads/fix-cart", { sha: second });
  const head = (await github("GET", `/pulls/${pr.number}`)).head.sha;
  ok = head === second && pr.head.sha === first;
  line = ok
    ? "ok: the open pull request's head moved to the pushed commit"
    : `FAIL emulated GitHub: after a push the pull request head is ${head === first ? "still the first commit" : head}, expected the pushed commit`;
} finally {
  await harness.close();
}
console.log(line);
process.exit(ok ? 0 : 1);
