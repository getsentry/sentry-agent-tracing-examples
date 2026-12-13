import { Effect, Layer, Option, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { AsyncResult } from "effect/reactivity";
import { Component, Query, UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { FactoryScreen, type TicketRow } from "../core/factory-screen.ts";

const params = new URLSearchParams(location.search);
const withoutNotice = new URL(location.href);
withoutNotice.searchParams.delete("notice");
const notices: Record<string, string> = {
  expired: "Your session expired. Sign in and try again.",
  denied: "Sign-in failed. Choose the configured Sentry account and organization, then try again.",
  github: "GitHub couldn’t finish registering this app. Start again from this page.",
  installation: "The app can’t read every listed repository yet. Check its installation and try again.",
  token: "Use the internal integration token. Check its project access and permissions, then try again.",
  changed: "The ticket changed since you opened it. No action was taken.",
  unavailable: "The service didn’t respond. Please try again.",
};

class ReadFactory extends Query.Service<ReadFactory>()("factory/Screen", {
  success: FactoryScreen,
  error: Schema.String,
  staleTime: "5 seconds",
  refetchInterval: (result) => AsyncResult.isSuccess(result) && result.value._tag === "SignedOut" ? undefined : "5 seconds",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
      const page = Number(params.get("page")) || 0;
      return () => client.get(`/api/factory?page=${page}`).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(FactoryScreen)),
        Effect.timeout("15 seconds"),
        Effect.mapError(() => "Couldn’t reach the factory"),
      );
    }),
  );
}

const Message = UiSchema.TaggedEnum({
  Select: { key: Schema.String },
  Draft: { key: Schema.String, id: Schema.String, text: Schema.String },
  Filter: { value: Schema.String },
  ConfirmIgnore: { key: Schema.String, revision: Schema.String },
});
type H = Html.H<typeof Message.Type>;
type Setup = Extract<FactoryScreen, { _tag: "Setup" }>;
type Floor = Extract<FactoryScreen, { _tag: "Floor" }>;

const Model = Schema.Struct({
  selected: Schema.String,
  search: Schema.String,
  confirm: Schema.String,
  drafts: Schema.Record(Schema.String, Schema.String),
});

const FactoryHome = Html.component({
  name: "FactoryHome",
  props: Schema.Struct({}),
  model: Model,
  message: Message,
  queries: { screen: { query: ReadFactory, args: () => ({}) } },
})
  .make({
    init: () => ({ selected: params.get("ticket") ?? "", search: "", confirm: "", drafts: {} }),
    update: ({ model }, message) => {
      switch (message._tag) {
        case "Draft": return { ...model, selected: message.key, drafts: { ...model.drafts, [message.id]: message.text } };
        case "Select": return { ...model, selected: message.key, confirm: "" };
        case "Filter": return { ...model, search: message.value };
        case "ConfirmIgnore": return { ...model, selected: message.key, confirm: message.revision };
      }
    },
    view: (h, model) => {
      const result = h.queries.screen;
      if (AsyncResult.isInitial(result)) {
        return h.main.class("center").attr("role", "status").children("Loading the factory…");
      }
      const value = Option.getOrUndefined(AsyncResult.value(result));
      if (!value) {
        return h.main.class("center").attr("role", "alert").children(
          h.h2("Couldn’t reach the factory"), h.p("Reconnecting in a few seconds…"), h.a.attr("href", "/").children("Try now"),
        );
      }
      const offline = AsyncResult.isFailure(result);
      const notice = notices[params.get("notice") ?? ""];
      const error = typeof notice === "string" && h.p.class("notice").attr("role", "alert").children(
        notice, " ", h.a.attr("href", withoutNotice.pathname + withoutNotice.search).children("Dismiss"),
      );
      if (value._tag === "SignedOut") {
        return h.main.class("gate").children(
          h.div.class("gate-copy").children(
            brand(h),
            h.h1("Software factory"),
            h.p("Follow a Sentry issue from triage to pull request. Step in when an agent needs a decision."),
            error,
            value.configured
              ? h.a.class("button primary").attr("href", "/api/factory/sign-in").children(
                  icon(h, "sentry"), "Sign in with Sentry", icon(h, "right"),
                )
              : h.p.class("notice").children("Sign-in is unavailable. Configure the Sentry application and operator at deploy time."),
          ),
          drawing(h),
        );
      }
      return h.div.class("app").children(
        h.header.class("top").children(
          brand(h),
          h.span.class("org").children(value.org),
          h.span.class("stage").children(icon(h, "branch"), value.stage),
          h.div.class("spacer"),
          value._tag === "Floor" && h.span.class(offline ? "offline" : "live").attrs({
            role: "status", title: offline ? "Showing the last update" : "Updates every five seconds",
          }).children(offline ? "Reconnecting…" : "Live"),
          post(h, "sign-out").children(h.button.class("quiet").children(icon(h, "exit"), "Sign out")),
        ),
        error,
        value._tag === "Setup" ? wizard(h, value) : floor(h, value, model),
      );
    },
  })
  .pipe(Component.provide(ReadFactory.layer));

const paths = {
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
  branch: "M6 3v12m0 0a3 3 0 1 1 0 6 3 3 0 1 1 0-6Zm12-12a3 3 0 1 1 0 6 3 3 0 1 1 0-6Zm0 6c0 7-12 2-12 6",
  pull: "M6 9v6M3.5 6a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0Zm0 12a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0Zm12 0a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0ZM18 15V9a3 3 0 0 0-3-3h-3m3-3-3 3 3 3",
  right: "M4 12h16m-6-6 6 6-6 6",
  external: "M5 19 19 5M6 5h13v13",
  exit: "M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5m0-8h11m-4-4 4 4-4 4",
  check: "m5 12 5 5L20 7",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2",
  progress: "M12 3a9 9 0 1 1-9 9M4 8l.6-1M8 4l-1 .6M12 7v5l3 2",
  pause: "M8 6v12M16 6v12",
  play: "M6 4v16l13-8Z",
  close: "m6 6 12 12M6 18 18 6",
  sentry: "M3 16l-1 2a1 1 0 0 0 1 1h5a7 7 0 0 0-3-6l2-3a11 11 0 0 1 5 9h4a15 15 0 0 0-7-12l2-3a1 1 0 0 1 2 0l9 14a1 1 0 0 1-1 1h-2",
  trace: "M2 12h4l3-8 5 16 3-8h5",
  inbox: "M3 13 6 5h12l3 8v6H3Zm0 0h5l2 3h4l2-3h5",
  fix: "m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
  review: "M2 12q10-16 20 0-10 16-20 0Zm7 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0Z",
};

function icon(h: H, name: keyof typeof paths) {
  return h.svg.attrs({
    viewBox: "0 0 24 24", width: "16", height: "16", fill: name === "play" ? "currentColor" : "none",
    stroke: "currentColor", "stroke-width": name === "pause" ? "4" : "1.8", "stroke-linecap": "round",
    "stroke-linejoin": "round", "aria-hidden": "true",
  }).children(h.path.attr("d", paths[name]));
}

function brand(h: H) {
  return h.a.class("brand").attr("href", "/").children(
    h.svg.attrs({ viewBox: "0 0 32 32", width: "28", height: "28", "aria-hidden": "true" }).children(
      h.path.attrs({ d: "M1 27V13l9-6v8l9-6v8l5-3 1-10h5l1 23Z", fill: "#ef581d" }),
      h.path.attrs({ d: "M6 22h4m3 0h4m3 0h5", stroke: "white", "stroke-width": "2.5" }),
    ), "Factory",
  );
}

const drawing = (h: H) => h.div.class("illustration").attr("aria-hidden", "true");
const post = (h: H, path: string) => h.form.attrs({ method: "post", action: "/api/factory/" + path });
const hidden = (h: H, name: string, value: string) => h.input.attrs({ type: "hidden", name, value });
const external = (h: H, href: string) => h.a.attrs({ href, target: "_blank", rel: "noopener noreferrer" });

function wizard(h: H, setup: Setup) {
  const sentry = setup.step === "sentry";
  const github = setup.step === "install";
  // sentry-manual: factory-sign-in
  const root = `https://${setup.org}.sentry.io/settings/developer-settings/`;
  // sentry-manual-end
  return h.section.class("setup").children(
    h.p.class("eyebrow").children("Factory setup"),
    h.h1(sentry ? "Connect Sentry" : github ? "Install your GitHub App" : "Connect GitHub"),
    h.ol.class("steps").children(
      h.li.class(!sentry && "current").children(sentry ? "✓ GitHub" : "1  GitHub"),
      h.li.class(sentry && "current").children("2  Sentry"),
    ),
    h.div.class("setup-body").children(
      setup.step === "missing_key" ? h.p("Deploy with a random FACTORY_ENCRYPTION_KEY of at least 32 characters to save credentials.") :
      sentry ? h.div(
        h.h2("Add the integration token"),
        h.p(`Your deployment created #${setup.team} and connected alerts for ${setup.projects.join(", ")}.`),
        h.p(
          external(h, setup.stage === "prod" ? root + encodeURIComponent(setup.integration) + "/" : root)
            .children("Open Sentry integrations ↗"),
          setup.stage === "prod" ? " and create a token for this stage’s internal integration." :
            " and use the shared read-only preview integration. A personal token won’t work.",
        ),
        post(h, "connect").children(
          h.label.attr("for", "token").children("Integration token"),
          h.input.attrs({ name: "token", type: "password", id: "token", autocomplete: "off", required: "", maxlength: "4096" }),
          h.p.class("sub").children("The Worker checks access before saving the encrypted token."),
          h.button.class("primary").children("Connect Sentry"),
        ),
      ) : h.div(
        h.h2(github ? "Give the app access" : "Create a GitHub App"),
        h.p(github ? "Install the app on just the repositories below, then come back to verify access." :
          "GitHub will ask you to name the app. It can push fixes, open pull requests, and read checks on the repositories you select."),
        h.ul(setup.repos.map((repo) => h.li(external(h, "https://github.com/" + repo).children(icon(h, "branch"), repo, icon(h, "external"))))),
        github ? h.div.class("actions").children(
          external(h, `https://github.com/apps/${setup.app}/installations/new`).class("button").children("Install on GitHub ↗"),
          post(h, "installed").children(h.button.class("primary").children("Verify installation")),
        ) : h.form.attrs({ method: "post", action: `https://github.com/settings/apps/new?state=${setup.state}` }).children(
          hidden(h, "manifest", setup.manifest!), h.button.class("primary").children("Continue to GitHub", icon(h, "right")),
        ),
      ),
    ),
    h.p.class("sub").children("New issues start arriving after both steps are complete."),
  );
}

const money = (n: number) => n > 0 && n < 10_000 ? "<$0.01" : "$" + (n / 1e6).toFixed(2);

const states: Record<string, string> = {
  waiting: "Waiting", triaging: "Triaging", fixing: "Fixing", pr_open: "PR open", reported: "Reported",
  declined: "Declined", merged: "Merged", resolved: "Resolved", abandoned: "Abandoned", stuck: "Needs you",
};
function group(t: TicketRow) {
  if (t.state === "stuck") return 0;
  return ["waiting", "triaging", "fixing", "pr_open"].includes(t.state) ? 1 : 2;
}

function statusIcon(t: TicketRow): keyof typeof paths {
  if (t.state === "stuck") return "pause";
  if (t.state === "waiting") return "clock";
  if (t.state === "pr_open") return "pull";
  if (t.state === "abandoned" || t.state === "declined") return "close";
  return group(t) === 1 ? "progress" : "check";
}

function capacity(h: H, c: Floor["capacity"]) {
  const fraction = (amount: number) => c.dailySpendMicros ? Math.min(1, amount / c.dailySpendMicros) : 0;
  const used = fraction(c.spentTodayMicros);
  const committed = fraction(c.spentTodayMicros + c.reservedMicros);
  return h.section.class("capacity").attr("aria-label", "Capacity").children(
    h.div.class("split").children(h.span("Daily spend"), h.span(h.b(money(c.spentTodayMicros)), " / " + money(c.dailySpendMicros))),
    h.div.class("meter").attr("aria-hidden", "true").children(
      Array.from({ length: 40 }, (_, i) => h.i.class(i < used * 40 ? "spent" : i < committed * 40 ? "reserved" : "")),
    ),
    h.div.class("split fine").children(h.span(money(c.reservedMicros) + " reserved"), h.span("Resets 00:00 UTC")),
    h.div.class("split slots").children(
      h.span("Review slots"), h.span.class("marks").attr("aria-hidden", "true").children(
        Array.from({ length: Math.min(12, c.reviewSlots) }, (_, i) => h.i.class(i < c.slotsHeld && "held")),
      ), h.span(h.b(String(c.slotsHeld)), " / " + c.reviewSlots),
    ),
    c.waiting > 0 && h.p.class("fine").children(c.waiting + " waiting for capacity"),
  );
}

function floor(h: H, data: Floor, model: typeof Model.Type) {
  // sentry-manual: factory-sign-in
  const sentry = `https://${data.org}.sentry.io`;
  // sentry-manual-end
  const tickets = data.tickets.toSorted((a, b) => group(a) - group(b));
  const query = model.search.trim().toLowerCase();
  const visible = tickets.filter((t) => (t.key + " " + t.title).toLowerCase().includes(query));
  const selected = model.selected ? tickets.find((t) => t.key === model.selected) : tickets[0];
  return h.main.class("workbench").children(
    h.aside.class("sidebar").children(
      h.div.class("queue-title").children(h.h2("Tickets"), h.span(String(data.total)),
        external(h, sentry + "/issues/").children("Sentry", icon(h, "external"))),
      data.total > 0 && h.label.class("search", model.search && "filtered").children(icon(h, "search"),
        h.input.attrs({ type: "search", placeholder: data.pages > 1 ? "Filter this page" : "Find a ticket", "aria-label": "Filter tickets" })
          .on("input", ({ value }) => Message.Filter({ value }))),
      h.div.class("queue").children(
        data.total === 0 ? h.p.class("fine").children("Tickets will appear here.") :
        visible.length === 0 ? h.p.class("fine").children("No matching tickets") :
        ["Needs you", "In progress", "Closed"].map((label, i) => {
          const rows = visible.filter((ticket) => group(ticket) === i);
          return rows.length > 0 && h.section.key(label).children(
            h.h3(label, h.span(String(rows.length))),
            rows.map((ticket) => h.button.class("ticket", ticket.state).key(ticket.key)
              .attr("aria-pressed", ticket.key === selected?.key ? "true" : "false")
              .on("click", Message.Select({ key: ticket.key })).children(
                h.span.class("state-icon").children(icon(h, statusIcon(ticket))),
                h.span.class("ticket-copy").children(
                  h.span.class("ticket-top").children(h.code(ticket.key), group(ticket) !== 0 && h.span(states[ticket.state])),
                  h.span.class("summary").children(ticket.title),
                ),
              )),
          );
        }),
      ),
      data.pages > 1 && h.nav(
        data.page > 0 && h.a.attr("href", "/?page=" + (data.page - 1)).children("Previous"),
        h.span(`${data.page + 1} / ${data.pages}`),
        data.page + 1 < data.pages && h.a.attr("href", "/?page=" + (data.page + 1)).children("Next"),
      ),
      capacity(h, data.capacity),
    ),
    h.div.class("desk").children(
      selected ? detail(h, selected, sentry, model) : model.selected ? h.section.class("empty").children(
        h.h1("Ticket no longer on this page"), h.p("Select another ticket or check the next page."),
      ) : h.section.class("empty").children(
        drawing(h), h.h1("No tickets yet"),
        h.p("Assign an issue in ", h.b(data.projects.join(", ")), " to ", h.b("#" + data.team), " to start the first run."),
        external(h, sentry + "/issues/").class("button primary").children("Find an issue", icon(h, "external")),
      ),
    ),
  );
}

function workflow(h: H, ticket: TicketRow) {
  const current = ticket.phase === "pr_open" ? 3
    : ticket.step === "reviewing" || ticket.step === "run_reviewer" ? 2
    : ticket.phase === "fixing" || ticket.phase === "waiting_slot_and_spend" ? 1 : 0;
  const names = ["Triage", "Fix", "Review", "Pull request"];
  const icons = ["inbox", "fix", "review", "pull"] as const;
  return h.ol.class("flow").attr("aria-label", "Progress").children(
    names.map((name, i) => h.li.class(i < current ? "past" : i === current ? "now" : "future")
      .attr("aria-current", i === current ? "step" : "false")
      .children(h.span(icon(h, i < current ? "check" : icons[i]!)), name)),
  );
}

function detail(h: H, ticket: TicketRow, sentry: string, model: typeof Model.Type) {
  const id = encodeURIComponent(ticket.key);
  // sentry-manual: factory-sign-in
  const permalink = ticket.issueUrl && URL.parse(ticket.issueUrl);
  const issue = permalink && permalink.origin === sentry && permalink.pathname.startsWith("/issues/")
    ? permalink.href : `${sentry}/issues/?query=${id}`;
  const conversation = `${sentry}/explore/agents/conversations/${id}/`;
  // sentry-manual-end
  const pull = ticket.pull;
  return h.article.class("detail", ticket.state).key(ticket.key).children(
    h.div.class("identity").children(
      external(h, issue).children(h.code(ticket.key), icon(h, "external")),
      h.span.class("status").children(icon(h, statusIcon(ticket)), states[ticket.state]),
    ),
    h.h1(ticket.title),
    h.div.class("metadata").children(
      h.span("Attempt ", h.b(String(ticket.attempt))),
      h.span("Budget used ", h.b(money(ticket.budgetSpentMicros)), " of ", h.b(money(ticket.budgetMicros))),
      h.span("Total spent ", h.b(money(ticket.spendMicros))),
    ),
    group(ticket) !== 2 && workflow(h, ticket),
    ticket.state === "stuck" && controls(h, ticket, model),
    h.div.class("resources").children(
      external(h, conversation).children(icon(h, "trace"), "Sentry conversation", icon(h, "external")),
      pull && external(h, `https://github.com/${pull.repo}/pull/${pull.number}`).children(
        icon(h, "pull"), `${pull.previous ? "Last PR" : "PR"} #${pull.number}`, h.span(pull.repo), icon(h, "external"),
      ),
    ),
  );
}

function controls(h: H, ticket: TicketRow, model: typeof Model.Type) {
  const choice = ticket.key + ":" + ticket.revision;
  const ignoring = choice === model.confirm;
  return post(h, "control").key(choice).class("controls").children(
    hidden(h, "ticket", ticket.key), hidden(h, "revision", ticket.revision),
    hidden(h, "page", params.get("page") ?? "0"),
    h.div.class("reason").children(
      h.span.class("signal").children(icon(h, "pause")),
      h.div(h.h2(ticket.budgetSpentMicros >= ticket.budgetMicros ? "Budget reached" : "Work paused"),
        h.p(ticket.reason || "Open the Sentry conversation for details.")),
    ),
    h.label.attr("for", "hint").children("Hint for the agent ", h.span("Optional")),
    h.textarea.attrs({ id: "hint", name: "hint", rows: "3", placeholder: "What should the agent try next?", maxlength: "1000" })
      .value(model.drafts[choice] ?? "")
      .on("focus", Message.Select({ key: ticket.key }))
      .on("input", ({ value }) => Message.Draft({ key: ticket.key, id: choice, text: value })),
    ignoring ? h.div.class("confirm").children(
      h.p("Abandon this ticket, close its open PR, and delete its branch? The Sentry issue will stay unchanged."),
      h.div.class("actions").children(
        h.button.class("secondary").attr("type", "button").on("click", Message.ConfirmIgnore({ key: ticket.key, revision: "" })).children("Cancel"),
        h.button.class("danger").attrs({ name: "action", value: "ignore" }).children("Abandon ticket"),
      ),
    ) : h.div.class("actions").children(
      h.button.class("quiet ignore").attr("type", "button").on("click", Message.ConfirmIgnore({ key: ticket.key, revision: choice })).children("Ignore…"),
      h.span.class("fine").children(`Fresh budget of ${money(ticket.budgetMicros)}`),
      h.button.class("primary").attrs({ name: "action", value: "resume" }).children(icon(h, "play"), "Resume"),
    ),
  );
}

// Native navigation keeps the login and integration exchange outside the UI runtime.
// Submit the named button so the browser sends the same action as a pointer click.
document.addEventListener("keydown", (event) => {
  const field = event.target;
  if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || !(field instanceof HTMLTextAreaElement)) return;
  const resume = field.form?.querySelector<HTMLButtonElement>('button[value="resume"]');
  if (resume) {
    event.preventDefault();
    field.form?.requestSubmit(resume);
  }
});

document.addEventListener("submit", (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  if (form.ariaBusy === "true") event.preventDefault();
  else form.ariaBusy = "true";
});
window.addEventListener("pageshow", () => {
  for (const form of document.forms) form.ariaBusy = null;
});

Layer.launch(
  Layer.suspend(() => BrowserHost.mount(FactoryHome, {}, document.getElementById("app")!)).pipe(
    Layer.provide(FetchHttpClient.layer),
  ),
).pipe(Effect.runFork);
