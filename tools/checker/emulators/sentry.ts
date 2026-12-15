// The issue API used by coding-factory. Each scenario seeds one issue through the
// local control route. The SDK's envelope receiver is separate from this API.
import { defineEmulator } from "@emulators/core";

interface Issue {
  id: string;
  shortId: string;
  status: string;
  assignedTo?: unknown;
}

interface IssueState {
  issue?: Issue;
  event?: unknown;
  comments: { data: { text: string } }[];
}

export const sentryEmulator = defineEmulator<IssueState>({
  name: "sentry",
  state: () => ({ comments: [] }),
  setup({ app, state }) {
    app.put("/_issue", async (c) => {
      const { issue, event } = await c.req.json<{ issue: Issue; event: unknown }>();
      state.issue = issue;
      state.event = event;
      state.comments = [];
      return c.json(issue);
    });
    const org = "/api/0/organizations/:org";
    const issue = org + "/issues/:id";
    app.get("/api/0/teams/:org/:slug/", (c) => c.json({ id: "1", slug: c.req.param("slug") }));
    app.get(org + "/shortids/:key/", (c) => state.issue?.shortId === c.req.param("key")
      ? c.json({ group: state.issue }) : c.notFound());
    app.get("/api/0/projects/:org/:project/stacktrace-link/", (c) => {
      const file = c.req.query("file");
      const repoName = "getsentry/coding-factory-fixture";
      return c.json({
        config: { repoName, provider: { key: "github" } },
        sourcePath: file,
        sourceUrl: file === "src/books.ts" ? `https://github.com/${repoName}/blob/main/${file}` : null,
        error: file === "src/books.ts" ? null : "file_not_found",
      });
    });
    app.get(org + "/events/", (c) => c.json({ data: [] }));
    app.use(issue + "/*", async (c, next) => {
      const id = c.req.path.split("/")[6];
      if (!state.issue || (state.issue.id !== id && state.issue.shortId !== id)) return c.notFound();
      return next();
    });
    app.get(issue + "/", (c) => c.json(state.issue!));
    app.put(issue + "/", async (c) => {
      const update = await c.req.json<Partial<Issue>>();
      if (update.status) state.issue!.status = update.status;
      if (update.assignedTo) state.issue!.assignedTo = update.assignedTo;
      return c.json(state.issue!);
    });
    app.get(issue + "/events/latest/", (c) => c.json(state.event));
    app.get(issue + "/comments/", (c) => c.json(state.comments));
    app.post(issue + "/comments/", async (c) => {
      const { text } = await c.req.json<{ text: string }>();
      if (!text) return c.json({ detail: "Missing text" }, 400);
      const comment = { data: { text } };
      state.comments.push(comment);
      return c.json(comment, 201);
    });
  },
});
