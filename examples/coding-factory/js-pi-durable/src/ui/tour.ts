import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

// Recorded on 17 Dec 2026. No operator session, ticket queries or commands.
const Action = UiSchema.TaggedEnum({
  Go: { step: Schema.Number },
  Compare: { before: Schema.Boolean },
});
type H = Html.H<typeof Action.Type>;

const source = (h: H, href: string, label: string) =>
  h.a
    .class("tour-source")
    .attrs({ href, target: "_blank", rel: "noopener noreferrer" })
    .children(label, h.span.attr("aria-hidden", "true").children("↗"));

// sentry-manual: factory-sign-in
const org = "https://sentry-developer-experience.sentry.io";
const issue = `${org}/issues/7902018823/`;
const trace = (id: string) => `${org}/explore/traces/trace/${id}/`;
const conversation = `${org}/explore/agents/conversations/CODING-FACTORY-FIXTURE-PROD-F/`;
// sentry-manual-end
const pull = "https://github.com/getsentry/coding-factory-fixture/pull/10";

const agents = [
  {
    role: "Triager",
    decision: "Traced the crash to the last page and asked for a fix.",
    calls: 1,
    micros: 1284,
    traceId: "fdffc808f022427b90ac67927aac4eb2",
  },
  {
    role: "Fixer",
    decision: "Reproduced the crash and changed how the service selects books.",
    calls: 6,
    micros: 80_419,
    traceId: "2409b871ae3c43b08397d3122c6d3347",
  },
  {
    role: "Reviewer",
    decision:
      "Checked the failure independently and approved the patch for a draft.",
    calls: 5,
    micros: 77_384,
    traceId: "4ab06f28c85d4d9e9e0c010ebc1e84b5",
  },
];
const total = agents.reduce((sum, agent) => sum + agent.micros, 0);
const dollars = (micros: number) => `$${(micros / 1_000_000).toFixed(4)}`;

const row = (h: H, label: string, value: string) =>
  h.div.class("tour-row").children(h.span(label), h.b(value));

const request = (h: H, before: boolean) =>
  h.div.class("book-request").children(
    h.div
      .class("tour-row")
      .children(
        h.code("GET /books?offset=3&limit=5"),
        h.b.class(before ? "bad" : "good").children(before ? "500" : "200")
      ),
    h.div
      .class("books")
      .attr("aria-hidden", "true")
      .children(
        [1, 2, 3, 4, 5].map((id) => h.span(`${id}`)),
        before && h.span.class("missing").children("?")
      ),
    before
      ? h.p(
          "The service skipped three books, found two and tried to read a sixth book that didn’t exist."
        )
      : h.p(
          "The service returned the two remaining books, The Dispossessed and Parable of the Sower."
        )
  );

const incident = (h: H) =>
  h.div.children(
    h.h2("The last page crashed"),
    request(h, true),
    source(h, issue, "Open the issue in Sentry")
  );
const timeline = (h: H) =>
  h.div.children(
    h.h2("From handoff to draft in 7m 12s"),
    h.ol
      .class("tour-timeline")
      .children(
        agents.map((agent) =>
          h.li.children(h.b(agent.role), h.p(agent.decision))
        )
      ),
    source(h, conversation, "Open the agent conversation in Sentry")
  );
const change = (h: H) =>
  h.div.children(
    h.h2("Return only the books that exist"),
    h.div
      .class("tour-diff")
      .children(
        h.code("−  summarize(books[i]!)"),
        h.code("+  books.slice(offset, offset + limit)"),
        h.code("     .map(summarize)")
      ),
    row(h, "Before the patch", "2 tests failed"),
    row(h, "After the patch", "6 of 6 passed"),
    row(h, "GitHub checks", "9 of 9 passed"),
    source(h, pull, "Read the pull request on GitHub")
  );
const release = (h: H, before: boolean) =>
  h.div.children(
    h.div.class("tour-switch").children(
      [true, false].map((old) =>
        h.button
          .attr("aria-pressed", before === old ? "true" : "false")
          .on("click", Action.Compare({ before: old }))
          .children(old ? "Before" : "After")
      )
    ),
    h.div
      .attr("aria-live", "polite")
      .children(
        request(h, before),
        row(h, "First page", "4 correct"),
        row(h, "Last page", before ? "6 failed" : "4 correct"),
        source(
          h,
          trace(
            before
              ? "41c859a66292428fb581b567e6a6a8b9"
              : "b51c190596a04af7992f60ba62f08c2a"
          ),
          "Open the request in Sentry"
        )
      )
  );
const costs = (h: H) =>
  h.div.children(
    h.h2("12 model calls across 3 agents"),
    h.div.class("tour-costs").children(
      agents.map((agent) =>
        h.div.children(
          h.div
            .class("tour-row")
            .children(
              source(h, trace(agent.traceId), agent.role),
              h.span(agent.calls === 1 ? "1 call" : `${agent.calls} calls`),
              h.b(dollars(agent.micros))
            ),
          h.meter.attrs({
            min: "0",
            max: String(total),
            value: String(agent.micros),
            "aria-label": `${agent.role} share of model cost`,
          })
        )
      )
    ),
    row(h, "Model cost this attempt", dollars(total)),
    source(h, conversation, "Open all three runs in Sentry")
  );
const tools = (h: H) =>
  h.div.children(
    h.h2("Inside a successful tool call"),
    h.div
      .class("tour-log")
      .children(h.code("npm install"), h.code("SELF_SIGNED_CERT_IN_CHAIN")),
    row(h, "First install", "Blocked"),
    row(h, "Retry without verification", "Succeeded"),
    row(h, "Bypass saved in the patch", "No"),
    source(
      h,
      trace("2409b871ae3c43b08397d3122c6d3347"),
      "Open the fixer trace in Sentry"
    )
  );

const steps = [
  {
    name: "Issue",
    subject: "application",
    title: "A reader can’t see the last two books",
    body: "The Factory turns production problems into tested code changes. People decide what ships.",
    note: "We deliberately put a bug back in a test app. Sentry captured the failing request and reopened the issue.",
    next: "Follow the ticket",
    view: incident,
  },
  {
    name: "Ticket",
    subject: "Factory",
    title: "How does an issue become a fix?",
    body: "Sentry notified the Factory. The Factory reopened the ticket, fetched the new error and put three agents to work.",
    note: "A trace records what an agent did, from model calls to tools it ran. Sentry groups the three traces under one ticket.",
    next: "Inspect the patch",
    view: timeline,
  },
  {
    name: "Review",
    subject: "Factory",
    title: "Who decides what ships?",
    body: "The Factory opened a draft pull request. A person checked the tests, merged the change and deployed the new version.",
    note: "Sentry marked the issue resolved before the new version served a single request. We still need to check the result.",
    next: "Check production",
    view: change,
  },
  {
    name: "Production",
    subject: "application",
    title: "Did the change work?",
    body: "The Factory checked Sentry for requests on the new release. All eight that reached the app returned the right books. Compare the last page before and after.",
    note: "Two earlier requests failed while the server was starting. They never reached the app, so this check couldn’t see them.",
    next: "Inspect agent runs",
    view: release,
  },
  {
    name: "Agent runs",
    subject: "Factory",
    title: "What did the agents cost?",
    body: "Sentry traced each agent’s model and tool calls. This attempt cost about 16 cents in model calls. The review cost almost as much as the fix.",
    note: "All six of the fixer’s tool calls reported success. Looking inside one of those calls revealed a shortcut.",
    next: "Follow the fixer",
    view: costs,
  },
  {
    name: "Tool calls",
    subject: "Factory",
    title: "What did the tests miss?",
    body: "The installer couldn’t verify the certificate of the network proxy inside the Factory’s sandbox. The fixer skipped that safety check for one install.",
    note: "The next fix belongs in the Factory. In a local test, we showed the installer where to find the trusted certificate. It fetched 28 packages with verification on.",
    next: "Replay tour",
    view: tools,
  },
] as const;

export const GuidedTour = Html.component({
  name: "GuidedTour",
  props: Schema.Struct({}),
  model: Schema.Struct({ step: Schema.Number, before: Schema.Boolean }),
  message: Action,
}).make({
  init: () => ({ step: 0, before: false }),
  update: ({ model }, action) =>
    Action.match(action, {
      Go: ({ step }) => ({ step, before: false }),
      Compare: ({ before }) => ({ ...model, before }),
    }),
  view: (h, model) => {
    const i = model.step;
    const step = steps[i] ?? steps[0];
    return h.div.class("guided").children(
      h.header
        .class("top")
        .children(
          h.span.class("brand").children("Factory"),
          h.span.class("tour-tag").children("Guided tour"),
          h.div.class("spacer"),
          h.a.class("tour-link").attr("href", "/").children("Exit tour")
        ),
      h.main.class("tour-layout").children(
        h.section.class("tour-guide").children(
          h.div
            .class("tour-kicker")
            .children(
              `Observe the ${step.subject}`,
              h.span(`${i + 1} of ${steps.length}`)
            ),
          h.nav.attr("aria-label", "Tour steps").children(
            steps.map((item, n) =>
              h.button
                .attrs({
                  "aria-label": `${n + 1}. ${item.name}`,
                  "aria-current": n === i ? "step" : "false",
                  title: item.name,
                })
                .class(n <= i ? "reached" : "")
                .on("click", Action.Go({ step: n }))
                .children(h.span())
            )
          ),
          h.div
            .class("tour-copy")
            .attrs({ "aria-live": "polite", "aria-atomic": "true" })
            .children(h.h1(step.title), h.p(step.body), h.p(step.note)),
          h.div.class("tour-actions").children(
            h.button
              .class("secondary")
              .attr("aria-disabled", i === 0 ? "true" : "false")
              .on("click", Action.Go({ step: Math.max(0, i - 1) }))
              .children("Back"),
            h.button
              .class("primary")
              .on("click", Action.Go({ step: (i + 1) % steps.length }))
              .children(
                step.next,
                h.span
                  .attr("aria-hidden", "true")
                  .children(i === steps.length - 1 ? "↻" : "→")
              )
          )
        ),
        h.section
          .class("tour-canvas")
          .attr("aria-label", step.name)
          .children(
            h.article
              .class("tour-sheet")
              .children(
                h.div
                  .class("tour-caption")
                  .children("Books API", h.span(" / "), step.name),
                step.view(h, model.before)
              ),
            h.p
              .class("tour-date")
              .children("Recorded 17 Dec 2026 · Sentry links require access")
          )
      )
    );
  },
});
