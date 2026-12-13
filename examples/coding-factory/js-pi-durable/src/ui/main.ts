import { Effect, Layer, Option, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { AsyncResult } from "effect/reactivity";
import { Component, Query, UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { FactoryScreen, type TicketRow } from "../core/factory-screen.ts";

const params = new URLSearchParams(location.search);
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

const Message = UiSchema.TaggedEnum({ ConfirmIgnore: { revision: Schema.String } });
type H = Html.H<typeof Message.Type>;
type Setup = Extract<FactoryScreen, { _tag: "Setup" }>;
type Floor = Extract<FactoryScreen, { _tag: "Floor" }>;

const FactoryHome = Html.component({
  name: "FactoryHome",
  props: Schema.Struct({}),
  model: Schema.String,
  message: Message,
  queries: { screen: { query: ReadFactory, args: () => ({}) } },
})
  .make({
    init: () => "",
    update: (_, message) => message.revision,
    view: (h, confirm) => {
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
        notice, " ", h.a.attr("href", "/").children("Dismiss"),
      );
      if (value._tag === "SignedOut") {
        return h.main.class("center").children(
          h.section.class("welcome").children(
            h.div.class("intro").children(
              brand(h),
              h.h1("Sign in"),
              h.p("Connect your repositories, follow fixes, and help agents when they get stuck."),
              error,
              value.configured
                ? h.a.class("button primary").attr("href", "/api/factory/sign-in").children("Sign in with Sentry", h.span("→"))
                : h.p.class("notice").children("Sign-in is unavailable. Set FACTORY_OPERATOR_ID at deploy time."),
            ),
            h.div.class("illustration").attr("aria-hidden", "true"),
          ),
        );
      }
      return h.div(
        h.header(h.div.class("wrap bar").children(
          brand(h), h.span.class("stage").children(value.stage),
          h.span.class("org").children(value.org),
          post(h, "sign-out").children(h.button.class("quiet").children("Sign out")),
        )),
        h.main.class("wrap").children(error, value._tag === "Setup" ? wizard(h, value) : floor(h, value, confirm, offline)),
      );
    },
  })
  .pipe(Component.provide(ReadFactory.layer));

function brand(h: H) {
  return h.a.class("brand").attr("href", "/").children(
    h.svg.attrs({ viewBox: "0 0 32 32", width: "30", height: "30", "aria-hidden": "true" }).children(
      h.path.attrs({ d: "M2 27V13l9-6v7l9-6v7l5-3V4h5v23Z", fill: "currentColor" }),
      h.path.attrs({ d: "M7 21h4m3 0h4m3 0h4", stroke: "white", "stroke-width": "3" }),
    ), "Software factory",
  );
}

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
    h.div.class("panel setup-body").children(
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
        h.ul(setup.repos.map((repo) => h.li(external(h, "https://github.com/" + repo).children(repo, " ↗")))),
        github ? h.div.class("actions").children(
          external(h, `https://github.com/apps/${setup.app}/installations/new`).class("button").children("Install on GitHub ↗"),
          post(h, "installed").children(h.button.class("primary").children("Verify installation")),
        ) : h.form.attrs({ method: "post", action: `https://github.com/settings/apps/new?state=${setup.state}` }).children(
          hidden(h, "manifest", setup.manifest!), h.button.class("primary").children("Continue to GitHub →"),
        ),
      ),
    ),
    h.p.class("sub").children("Incoming webhooks are dropped until setup is complete."),
  );
}

const money = (micros: number) => micros > 0 && micros < 10_000 ? "<$0.01" : "$" + (micros / 1e6).toFixed(2);

function floor(h: H, data: Floor, confirm: string, offline: boolean) {
  const c = data.capacity;
  // sentry-manual: factory-sign-in
  const sentry = `https://${data.org}.sentry.io`;
  // sentry-manual-end
  return h.section.class("floor").children(
    h.div.class("heading").children(h.h1("Tickets"), h.span.class(offline ? "notice" : "live").attr("role", "status").children(offline ? "Reconnecting…" : "Live · 5s")),
    h.section.class("panel stats").attr("aria-label", "Capacity").children(
      h.div(h.p("Review slots"), h.strong(String(c.slotsHeld), h.small(` / ${c.reviewSlots}`)),
        h.div.class("slots").attr("aria-hidden", "true").children(
          Array.from({ length: Math.min(c.reviewSlots, 20) }, (_, i) => h.i.class(i < c.slotsHeld && "held")),
        )),
      h.div(h.p("Spend today · UTC"), h.strong(money(c.spentTodayMicros), h.small(" / " + money(c.dailySpendMicros))),
        h.p.class("sub").children(`${money(c.reservedMicros)} reserved`)),
      h.div(h.p("Waiting for capacity"), h.strong(String(c.waiting)),
        h.p.class("sub").children(`${data.budget} per attempt`)),
    ),
    h.div.class("heading").children(h.h2(`All tickets (${data.total})`), external(h, sentry + "/issues/").children("Sentry issues ↗")),
    data.total === 0 ? h.div.class("panel empty").children(
      h.div.class("illustration").attr("aria-hidden", "true"),
      h.h2("No tickets yet"),
      h.p("To start a ticket, assign an issue in ", data.projects.join(", "), " to ", h.b("#" + data.team), "."),
      external(h, sentry + "/issues/").class("button primary").children("Find an issue ↗"),
    ) : h.div.class("panel table").children(
      h.div.class("columns labels").attr("aria-hidden", "true").children(h.span("Issue"), h.span("Status"), h.span("Spend"), h.span("Links")),
      data.tickets.map((ticket) => ticketRow(h, ticket, sentry, confirm)),
    ),
    (data.pages > 1 || data.page > 0) && h.nav(
      data.page > 0 && h.a.attr("href", "/?page=" + (data.page - 1)).children("← Previous"),
      h.span(`Page ${data.page + 1} of ${data.pages}`),
      data.page + 1 < data.pages && h.a.attr("href", "/?page=" + (data.page + 1)).children("Next →"),
    ),
  );
}

const states: Record<string, string> = {
  waiting: "Waiting", triaging: "Triaging", fixing: "Fixing", pr_open: "In review", reported: "Reported",
  declined: "Declined", merged: "Merged", resolved: "Resolved", abandoned: "Abandoned", stuck: "Stuck",
};

function ticketRow(h: H, ticket: TicketRow, sentry: string, confirm: string) {
  const id = encodeURIComponent(ticket.key);
  // Only link to a permalink in the configured organization. Old deliveries may lack one.
  // sentry-manual: factory-sign-in
  const permalink = ticket.issueUrl && URL.parse(ticket.issueUrl);
  const issue = permalink && permalink.origin === sentry && permalink.pathname.startsWith("/issues/")
    ? permalink.href : `${sentry}/issues/?query=${id}`;
  const conversation = `${sentry}/explore/agents/conversations/${id}/`;
  // sentry-manual-end
  const choice = ticket.key + ":" + ticket.revision;
  const ignoring = confirm === choice;
  return h.article.key(ticket.key).children(
    h.div.class("columns").children(
      h.div(
        external(h, issue).class("key").children(ticket.key),
        h.h3(ticket.title),
      ),
      h.div(h.span.class("status", ticket.state).children(states[ticket.state] ?? ticket.state), h.p.class("sub").children("Attempt " + ticket.attempt)),
      h.span.class("cost").children(money(ticket.spendMicros)),
      h.div.class("links").children(
        external(h, conversation).children("Conversation ↗"),
        ticket.pull && external(h, `https://github.com/${ticket.pull.repo}/pull/${ticket.pull.number}`)
          .children(`${ticket.pull.previous ? "Last PR" : "PR"} #${ticket.pull.number} ↗`),
      ),
    ),
    ticket.state === "stuck" && post(h, "control").key(choice).class("controls").children(
      hidden(h, "ticket", ticket.key), hidden(h, "revision", ticket.revision),
      h.p(h.b("Stopped"), " · ", ticket.reason || "Check the conversation for details."),
      h.div.class("actions").children(
        h.input.attrs({ name: "hint", "aria-label": "Hint for " + ticket.key, placeholder: "Optional hint for the agent", maxlength: "1000" }),
        h.button.class("primary").attrs({ name: "action", value: "resume" }).children("Resume"),
        h.button.class("quiet").attr("type", "button").on("click", Message.ConfirmIgnore({ revision: ignoring ? "" : choice }))
          .children(ignoring ? "Cancel" : "Ignore"),
      ),
      ignoring ? h.div.class("warning").children(
        h.p("Abandon this ticket, close its open PR, and delete its branch? The Sentry issue will stay unchanged."),
        h.button.class("danger").attrs({ name: "action", value: "ignore" }).children("Abandon ticket"),
      ) : h.p.class("sub").children(`Resume keeps this attempt and grants a fresh ${money(ticket.budgetMicros)} budget.`),
    ),
  );
}

Layer.launch(
  Layer.suspend(() => BrowserHost.mount(FactoryHome, {}, document.getElementById("app")!)).pipe(
    Layer.provide(FetchHttpClient.layer),
  ),
).pipe(Effect.runFork);
