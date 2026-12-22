import { Effect, Layer, Option, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { AsyncResult } from "effect/reactivity";
import { Component, Query } from "effect/ui";
import { BrowserHost, Html, HtmlCommand } from "effect/ui/html";

import type { ActivityPage, TicketRow } from "../core/factory-screen.ts";
import { FactoryScreenSchema } from "../core/factory-screen.ts";
import { needsAcknowledgment } from "../core/production.ts";
import type { Verification } from "../core/production.ts";
import { hasText, nonEmpty } from "../core/text.ts";
import type { TicketControl } from "../core/ticket-control.ts";
import { initBoard, Message, Model, updateBoard } from "./board-state.ts";
import type { H } from "./board-state.ts";
import {
  demoFloor,
  recordedKey,
  checkoutChange,
  searchCheck,
} from "./demo-data.ts";
import { attachGuide } from "./guide-position.ts";
import { ReadActivity } from "./read-activity.ts";
import * as Guide from "./tour.ts";

const params = new URLSearchParams(location.search);
const demo = params.has("demo");
// Form redirects select a ticket once. Reloading the board keeps only its page.
if (params.has("ticket") || params.has("notice")) {
  const url = new URL(location.href);
  url.searchParams.delete("ticket");
  url.searchParams.delete("notice");
  history.replaceState(history.state, "", url);
}
const notices: Record<string, string> = {
  expired: "Your session expired. Sign in and try again.",
  denied:
    "Sign-in failed. Choose the configured Sentry account and organization, then try again.",
  github:
    "GitHub couldn’t finish registering this app. Start again from this page.",
  installation:
    "The app can’t read every listed repository yet. Check its installation and try again.",
  token:
    "Use the internal integration token. Check its project access and permissions, then try again.",
  noTrace:
    "No matching trace was found. If this run just finished, try again in a minute.",
  changed: "The ticket changed since you opened it. No action was taken.",
  unavailable: "The service didn’t respond. Please try again.",
};

class ReadFactory extends Query.Service<ReadFactory>()("factory/Screen", {
  success: FactoryScreenSchema,
  error: Schema.String,
  staleTime: "5 seconds",
  refetchInterval: (result) =>
    AsyncResult.isSuccess(result) &&
    FactoryScreenSchema.guards.SignedOut(result.value)
      ? undefined
      : "5 seconds",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* loadScreen() {
      const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
      const page = Number(params.get("page")) || 0;
      return () =>
        client.get(`/api/factory?page=${page}`).pipe(
          Effect.flatMap(
            HttpClientResponse.schemaBodyJson(FactoryScreenSchema)
          ),
          Effect.timeout("15 seconds"),
          Effect.mapError(() => "Couldn’t reach the factory")
        );
    })
  );
}

type Setup = typeof FactoryScreenSchema.cases.Setup.Type;
type Floor = typeof FactoryScreenSchema.cases.Floor.Type;

const FactoryHome = Html.component({
  name: "FactoryHome",
  props: Schema.Struct({}),
  model: Model,
  message: Message,
  queries: {
    screen: { query: ReadFactory, args: () => ({}) },
    activity: {
      query: ReadActivity,
      args: ({ model }) =>
        model.selected && model.before
          ? { ticket: model.selected, before: model.before }
          : undefined,
    },
  },
})
  .make({
    init: () => ({
      ...initBoard(),
      selected: params.get("ticket") ?? "",
      notice: params.get("notice") ?? "",
    }),
    update: ({ model }, message) => updateBoard(model, message),
    view: (h, model) => {
      const result = h.queries.screen;
      if (AsyncResult.isInitial(result)) {
        return h.main
          .class("center")
          .attr("role", "status")
          .children("Loading the factory…");
      }
      const value = Option.getOrUndefined(AsyncResult.value(result));
      if (!value) {
        return h.main
          .class("center")
          .attr("role", "alert")
          .children(
            h.h2("Couldn’t reach the factory"),
            h.p("Reconnecting in a few seconds…"),
            h.a.attr("href", "/").children("Try now")
          );
      }
      const offline = AsyncResult.isFailure(result);
      if (FactoryScreenSchema.guards.SignedOut(value)) {
        return h.main
          .class("gate")
          .children(
            h.div
              .class("gate-copy")
              .children(
                h.h1("Software factory"),
                h.p(
                  "The Factory turns production problems into tested code changes. People decide what ships."
                ),
                notice(h, model.notice),
                value.configured
                  ? h.a
                      .class("button primary")
                      .attr("href", "/api/factory/sign-in")
                      .children(
                        icon(h, "sentry"),
                        "Sign in with Sentry",
                        icon(h, "right")
                      )
                  : h.p
                      .class("notice")
                      .children(
                        "Sign-in is unavailable. Configure the Sentry application and operator at deploy time."
                      ),
                h.a
                  .class("open-tour")
                  .attr("href", "?demo")
                  .children("Take the guided tour", icon(h, "right"))
              )
          );
      }
      return app(h, value, model, offline, h.queries.activity);
    },
  })
  .pipe(Component.provide(Layer.merge(ReadFactory.layer, ReadActivity.layer)));

const tourButton = Html.ref("guide.launch", "button");
const closeTicket = Html.ref("ticket.close", "button");

// sentry-manual: factory-sign-in
const sentryOrigin = (org: string) => `https://${org}.sentry.io`;
// sentry-manual-end

const app = (
  h: H,
  value: Floor | Setup,
  model: typeof Model.Type,
  offline: boolean,
  history: AsyncResult.AsyncResult<ActivityPage, string>,
  tour?: typeof Guide.Tour.Type
) =>
  h.div.class("app").children(
    h.header.class("top").children(
      brand(h),
      h.span.class("org").children(value.org),
      h.span.class("stage").children(icon(h, "branch"), value.stage),
      h.div.class("spacer"),
      FactoryScreenSchema.guards.Floor(value) &&
        value.total > 0 &&
        external(h, `${sentryOrigin(value.org)}/issues/`)
          .class("issues")
          .children(icon(h, "sentry"), "Sentry issues", icon(h, "external")),
      !demo &&
        FactoryScreenSchema.guards.Floor(value) &&
        h.span
          .class(offline ? "offline" : "live")
          .attrs({
            role: "status",
            title: offline
              ? "Showing the last update"
              : "Updates every five seconds",
          })
          .children(offline ? "Reconnecting…" : "Live"),
      tour
        ? h.button
            .class("quiet")
            .ref(tourButton)
            .on("click", Message.Tour({ command: "start" }))
            .children(Guide.buttonLabel(tour))
        : h.a.class("tour-link").attr("href", "?demo").children("Tour"),
      demo
        ? h.a
            .class("tour-link")
            .attrs({ href: "/", "aria-label": "Exit demo" })
            .children(icon(h, "exit"), h.span("Exit demo"))
        : post(h, "sign-out").children(
            h.button.class("quiet").children(icon(h, "exit"), "Sign out")
          )
    ),
    (FactoryScreenSchema.guards.Setup(value) || !model.selected) &&
      notice(h, model.notice),
    FactoryScreenSchema.guards.Setup(value)
      ? wizard(h, value)
      : floor(h, value, model, offline, history, tour)
  );

const focusButton = (button: typeof Guide.nextButton) =>
  HtmlCommand.focus(button, () => Component.noop, { preventScroll: true });

const FactoryDemo = Html.component({
  name: "FactoryDemo",
  props: Schema.Struct({}),
  model: Schema.Struct({ ...Model.fields, tour: Guide.Tour }),
  message: Message,
}).make({
  init: ($) => {
    const selected = params.get("ticket") ?? "";
    const tour = Guide.initialTour;
    if (
      selected &&
      demoFloor(Guide.current(tour).moment).tickets.some(
        (t) => t.key === selected
      )
    ) {
      return $.set({ ...initBoard(), selected, tour: Guide.pause(tour) }).run(
        focusButton(closeTicket)
      );
    }
    return $.set({ ...initBoard(), tour }).run(focusButton(Guide.nextButton));
  },
  subscriptions: ({ model }) => [Guide.timer(model.tour)],
  update: ($, message) => {
    const { model } = $;
    const { tour } = model;
    const open =
      Message.guards.Select(message) &&
      message.key === recordedKey &&
      tour.visible &&
      Guide.opensTicket(tour);
    if (Message.guards.Tour(message) || open) {
      const command = Message.guards.Tour(message) ? message.command : "next";
      const next = Guide.navigate(tour, command);
      if (!next.visible) {
        return $.set({ ...model, tour: next }).run(
          focusButton(model.selected ? closeTicket : tourButton)
        );
      }
      if (next.step === tour.step && command !== "start") {
        return { ...model, tour: next };
      }
      const selected = Guide.tourTicket(next);
      const result = $.set({ ...initBoard(), tour: next, selected });
      // Opening or closing the ticket rebuilds the guide, which drops focus.
      return command === "tick" && selected === model.selected
        ? result
        : result.run(focusButton(Guide.focusTarget(next)));
    }
    if (
      Message.guards.Project(message) &&
      tour.visible &&
      Guide.current(tour).target === Guide.projectPicker
    ) {
      return {
        ...model,
        project: message.value,
        tour: { ...tour, playing: false },
      };
    }
    if (Message.guards.Select(message) && !message.key && !model.selected) {
      return model;
    }
    return { ...updateBoard(model, message), tour: Guide.pause(tour) };
  },
  view: (h, model) =>
    app(
      h,
      demoFloor(Guide.current(model.tour).moment),
      model,
      false,
      AsyncResult.initial(),
      model.tour
    ),
});

const paths = {
  stack: "m12 3 10 5-10 5L2 8l10-5ZM2 12l10 5 10-5M2 16l10 5 10-5",
  project: "m12 2 9 5v10l-9 5-9-5V7l9-5ZM3 7l9 5 9-5M12 12v10",
  warning: "M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0ZM12 7.5v5.4M12 16.5v.1",
  hours: "M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0ZM12 6v6l4 2",
  done: "M22 12A10 10 0 1 1 2 12a10 10 0 1 1 20 0ZM7 12l3 3 7-7",
  arrow: "m9 5 7 7-7 7",
  down: "m6 9 6 6 6-6",
  chart: "M4 20v-7m5 7V4m6 16V9m5 11V6",
  file: "M6 3h9l4 4v14H5V3h1Zm8 0v6h5M9 13h6m-6 4h4",
  user: "M8 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0Zm-4 12c0-7 16-7 16 0",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
  branch:
    "M6 3v12m0 0a3 3 0 1 1 0 6 3 3 0 1 1 0-6Zm12-12a3 3 0 1 1 0 6 3 3 0 1 1 0-6Zm0 6c0 7-12 2-12 6",
  pull: "M6 9v6M3.5 6a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0Zm0 12a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0Zm12 0a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0ZM18 15V9a3 3 0 0 0-3-3h-3m3-3-3 3 3 3",
  right: "M4 12h16m-6-6 6 6-6 6",
  external: "M5 19 19 5M6 5h13v13",
  exit: "M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5m0-8h11m-4-4 4 4-4 4",
  check: "m5 12 5 5L20 7",
  pause: "M8 6v12M16 6v12",
  play: "M6 4v16l13-8Z",
  close: "m6 6 12 12M6 18 18 6",
  sentry:
    "M3 16l-1 2a1 1 0 0 0 1 1h5a7 7 0 0 0-3-6l2-3a11 11 0 0 1 5 9h4a15 15 0 0 0-7-12l2-3a1 1 0 0 1 2 0l9 14a1 1 0 0 1-1 1h-2",
  trace: "M2 12h4l3-8 5 16 3-8h5",
  inbox: "M3 13 6 5h12l3 8v6H3Zm0 0h5l2 3h4l2-3h5",
  fix: "m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
  review: "M2 12q10-16 20 0-10 16-20 0Zm7 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0Z",
};

const icon = (h: H, name: keyof typeof paths) =>
  h.svg
    .attrs({
      viewBox: "0 0 24 24",
      width: "16",
      height: "16",
      fill: name === "play" ? "currentColor" : "none",
      stroke: "currentColor",
      "stroke-width": name === "pause" ? "4" : "1.8",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .children(h.path.attr("d", paths[name]));

const brand = (h: H) =>
  h.a
    .class("brand")
    .attr("href", demo ? "?demo" : "/")
    .children("Factory");

const notice = (h: H, key: string) => {
  const text = notices[key];
  return (
    typeof text === "string" &&
    h.p
      .class("notice")
      .attr("role", "alert")
      .children(
        text,
        " ",
        h.button.on("click", Message.Dismiss()).children("Dismiss")
      )
  );
};

const post = (h: H, path: string) =>
  h.form.attrs({ method: "post", action: `/api/factory/${path}` });
const hidden = (h: H, name: string, value: string) =>
  h.input.attrs({ type: "hidden", name, value });
const external = (h: H, href: string) =>
  h.a.attrs({ href, target: "_blank", rel: "noopener noreferrer" });

const wizard = (h: H, setup: Setup) => {
  const sentry = setup.step === "sentry";
  const github = setup.step === "install";
  // sentry-manual: factory-sign-in
  const root = `https://${setup.org}.sentry.io/settings/developer-settings/`;
  // sentry-manual-end
  const setupBody = () => {
    if (setup.step === "missing_key") {
      return h.p(
        "Deploy with a random FACTORY_ENCRYPTION_KEY of at least 32 characters to save credentials."
      );
    }
    if (sentry) {
      return h.div(
        h.h2("Add the integration token"),
        h.p(
          `Assign issues in ${setup.projects.join(", ")} to #${setup.team} after setup.`
        ),
        h.p(
          external(
            h,
            `${root + encodeURIComponent(setup.integration)}/`
          ).children("Open Sentry integrations ↗"),
          setup.stage === "prod"
            ? " and create a token for this stage’s internal integration."
            : " and create a read-only token for this preview. A personal token won’t work."
        ),
        post(h, "connect").children(
          h.label.attr("for", "token").children("Integration token"),
          h.input.attrs({
            name: "token",
            type: "password",
            id: "token",
            autocomplete: "off",
            required: "",
            maxlength: "4096",
          }),
          h.p
            .class("sub")
            .children(
              "The Worker checks access before saving the encrypted token."
            ),
          h.button.class("primary").children("Connect Sentry")
        )
      );
    }
    return h.div(
      h.h2(github ? "Give the app access" : "Create a GitHub App"),
      h.p(
        github
          ? "Install the app on just the repositories below, then come back to verify access."
          : "GitHub will ask you to name the app. It can push fixes, open pull requests, and read checks on the repositories you select."
      ),
      h.ul(
        setup.repos.map((repo) =>
          h.li(
            external(h, `https://github.com/${repo}`).children(
              icon(h, "branch"),
              repo,
              icon(h, "external")
            )
          )
        )
      ),
      github
        ? h.div
            .class("actions")
            .children(
              external(
                h,
                `https://github.com/apps/${setup.app}/installations/new`
              )
                .class("button")
                .children("Install on GitHub ↗"),
              post(h, "installed").children(
                h.button.class("primary").children("Verify installation")
              )
            )
        : h.form
            .attrs({
              method: "post",
              action: `https://github.com/settings/apps/new?state=${setup.state}`,
            })
            .children(
              hidden(h, "manifest", setup.manifest ?? ""),
              h.button
                .class("primary")
                .children("Continue to GitHub", icon(h, "right"))
            )
    );
  };
  const setupHeading = () => {
    if (sentry) {
      return "Connect Sentry";
    }
    if (github) {
      return "Install your GitHub App";
    }
    return "Connect GitHub";
  };
  return h.section
    .class("setup")
    .children(
      h.p.class("eyebrow").children("Factory setup"),
      h.h1(setupHeading()),
      h.ol
        .class("steps")
        .children(
          h.li
            .class(!sentry && "current")
            .children(sentry ? "✓ GitHub" : "1  GitHub"),
          h.li.class(sentry && "current").children("2  Sentry")
        ),
      h.div.class("setup-body").children(setupBody()),
      h.p
        .class("sub")
        .children("New issues start arriving after both steps are complete.")
    );
};

const money = (n: number) =>
  n > 0 && n < 10_000 ? "<$0.01" : `$${(n / 1e6).toFixed(2)}`;

const lanes = ["Needs you", "In progress", "Finished"] as const;
const laneInfo = {
  "Needs you": { icon: "user", empty: "Nothing needs your attention" },
  "In progress": { icon: "hours", empty: "No active tickets" },
  Finished: { icon: "done", empty: "No finished tickets" },
} as const;
const lane = (t: TicketRow) => {
  const result = t.verification;
  if (result?.acknowledgedAt !== undefined) {
    return "Finished";
  }
  if (result && needsAcknowledgment(result)) {
    return "Needs you";
  }
  if (result?.status === "waiting" || result?.status === "unavailable") {
    return "In progress";
  }
  switch (t.state) {
    case "stuck": {
      return "Needs you";
    }
    case "pr_open": {
      return t.pull && t.pull.previous !== true ? "Needs you" : "In progress";
    }
    case "waiting":
    case "triaging":
    case "fixing": {
      return "In progress";
    }
    default: {
      return "Finished";
    }
  }
};

const states: Record<string, string> = {
  waiting: "Waiting for capacity",
  triaging: "Triaging issue",
  fixing: "Working on a fix",
  pr_open: "Opening draft",
  reported: "Reported",
  declined: "Declined",
  merged: "Merged",
  resolved: "Resolved",
  abandoned: "Abandoned",
  stuck: "Work paused",
};
const paused: Record<string, string> = {
  triage_gather_and_run: "Paused while reading evidence",
  claim_and_fix: "Paused while claiming issue",
  open_pr: "Couldn’t open draft",
  push_branch: "Couldn’t push branch",
  run_fixer: "Paused while fixing",
  run_reviewer: "Paused during review",
  run_triager: "Paused during triage",
};

const verificationLabels = {
  verified: "Production check passed",
  regressed: "Production check failed",
  waiting: "Waiting for production traffic",
  insufficient: "Missing release evidence",
  unavailable: "Couldn’t check release",
  removed: "Release check removed",
};

const status = (t: TicketRow) => {
  if (t.verification) {
    return verificationLabels[t.verification.status];
  }
  if (t.state === "stuck") {
    if (t.budgetSpentMicros >= t.budgetMicros) {
      return "Spending limit reached";
    }
    return paused[t.step ?? ""] ?? states.stuck;
  }
  if (t.state === "pr_open" && lane(t) === "Needs you") {
    return "Waiting for your review";
  }
  if (t.goal === "instrument" && t.state === "fixing") {
    return t.step === "reviewing" ? "Checking telemetry" : "Adding telemetry";
  }
  if (t.goal === "instrument" && t.state === "merged") {
    return "Telemetry merged";
  }
  if (t.state === "fixing") {
    if (t.step === "reviewing") {
      return "Agent reviewing fix";
    }
    if (t.step === "pushing") {
      return "Pushing changes";
    }
  }
  if (t.state === "abandoned" && t.activity[0]?.event === "pr_closed") {
    return "Closed without merge";
  }
  return states[t.state] ?? t.state;
};

const timestamp = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
});

const isReview = (ticket: TicketRow) =>
  ticket.state === "pr_open" && lane(ticket) === "Needs you";

const cardAction = (t: TicketRow) => {
  if (isReview(t) && t.pull) {
    return `Review PR #${t.pull.number}`;
  }
  if (t.state === "stuck") {
    return t.budgetSpentMicros >= t.budgetMicros
      ? `Review ${money(t.budgetMicros)} limit`
      : "Decide how to proceed";
  }
  if (t.verification && needsAcknowledgment(t.verification)) {
    return t.verification.status === "regressed"
      ? "Investigate failed release"
      : "Check release evidence";
  }
  return "";
};

const statusIcon = (ticket: TicketRow): keyof typeof paths => {
  if (ticket.verification) {
    if (ticket.verification.status === "verified") {
      return "done";
    }
    return needsAcknowledgment(ticket.verification) ? "warning" : "trace";
  }
  if (ticket.state === "stuck") {
    return "pause";
  }
  if (ticket.state === "pr_open") {
    return "pull";
  }
  if (ticket.state === "triaging") {
    return "search";
  }
  if (ticket.state === "fixing") {
    return ticket.step === "reviewing" ? "review" : "fix";
  }
  if (ticket.state === "waiting") {
    return "hours";
  }
  if (ticket.state === "merged" || ticket.state === "resolved") {
    return "done";
  }
  return "file";
};

const card = (h: H, t: TicketRow) => {
  const action = cardAction(t);
  const at = t.activity.at(0)?.at;
  return h.button
    .key(t.key)
    .class("ticket", t.verification?.status ?? t.state)
    .attrs({ "aria-haspopup": "dialog", "data-ticket": t.key })
    .on("click", Message.Select({ key: t.key }))
    .children(
      h.span
        .class("split")
        .children(
          h.code(t.key),
          at !== undefined &&
            h.time
              .attr("datetime", new Date(at).toISOString())
              .children(timestamp.format(at))
        ),
      h.span.class("summary").children(t.title),
      h.span
        .class("ticket-foot")
        .children(
          h.span
            .class("status")
            .children(icon(h, statusIcon(t)), action || status(t)),
          action
            ? icon(h, "right")
            : h.span
                .class("price")
                .children(t.spendMicros ? money(t.spendMicros) : "No spend")
        )
    );
};
const duration = (ms: number) => {
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) {
    return seconds ? `${seconds}s` : "<1s";
  }
  const rest = seconds % 60;
  return `${Math.floor(seconds / 60)}m${rest ? ` ${rest}s` : ""}`;
};
const weekly = (h: H, { capacity, org }: Floor) => {
  const summary = capacity.evaluation;
  if (!summary || !summary.total) {
    return null;
  }
  const stopped = summary.roles.reduce((sum, role) => sum + role.failed, 0);
  return h.details
    .class("evaluation")
    .children(
      h.summary(icon(h, "chart"), "Agent runs", icon(h, "down")),
      h.div
        .class("week")
        .children(
          h.div
            .class("split")
            .children(
              h.h2("Last 7 days"),
              stopped > 0 && h.span(`${stopped} needed help`)
            ),
          h.p
            .class("fine")
            .children(
              `Through ${timestamp.format(summary.at)} UTC · ${summary.covered} of ${summary.total} tickets checked`
            ),
          ...summary.roles.map((r) =>
            h.div
              .class("week-role")
              .children(
                h.b(r.role),
                h.code(
                  demo && r.version === "unknown"
                    ? "replay"
                    : r.version.slice(0, 7)
                ),
                h.span(`${r.runs} ${r.runs === 1 ? "run" : "runs"}`),
                h.span(`${duration(r.durationMs / r.runs)} avg`),
                h.span(money(r.costMicros)),
                r.failed > 0 &&
                  h.span.class("failed").children(`${r.failed} needed help`),
                !demo &&
                  hasText(r.example) &&
                  external(
                    h,
                    `https://${org}.sentry.io/explore/agents/conversations/${encodeURIComponent(r.example)}/`
                  ).children("Inspect run", icon(h, "external"))
              )
          ),
          !summary.roles.length && h.p("No recorded runs in this window.")
        )
    );
};

const capacity = (h: H, { capacity: c, modelRoute }: Floor) =>
  h.section
    .class("capacity")
    .attr("aria-label", "Factory capacity")
    .children(
      h.h2("Today"),
      h.div
        .class("balance")
        .attr("title", "Resets at 00:00 UTC")
        .children(
          h.span("Spend"),
          h.span(
            h.b(money(c.spentTodayMicros)),
            " / ",
            money(c.dailySpendMicros)
          )
        ),
      h.progress.attrs({
        value: String(c.spentTodayMicros),
        max: String(c.dailySpendMicros),
        "aria-label": "Today's spending",
      }),
      c.reservedMicros > 0 && h.span(`${money(c.reservedMicros)} reserved`),
      h.div
        .class("balance")
        .children(
          h.span("Review slots"),
          h.span(h.b(String(c.slotsHeld)), " / ", String(c.reviewSlots))
        ),
      h.progress.attrs({
        value: String(c.slotsHeld),
        max: String(c.reviewSlots),
        "aria-label": "Review slots in use",
      }),
      c.waiting > 0 && h.span(`${c.waiting} waiting`),
      h.p(modelRoute === "direct" ? "Anthropic + OpenAI" : "OpenRouter")
    );

const projects = (h: H, data: Floor, project: string) => {
  const item = (value: string) =>
    h.button
      .attr("aria-pressed", value === project ? "true" : "false")
      .on("click", Message.Project({ value }))
      .children(
        icon(h, value ? "project" : "stack"),
        h.span(value || "All projects"),
        data.pages <= 1 &&
          h.small(
            String(
              value
                ? data.tickets.filter((t) => t.project === value).length
                : data.total
            )
          )
      );
  return h.nav
    .class("projects")
    .attr("aria-label", "Projects")
    .children(
      h.h2(data.pages > 1 ? "Projects on this page" : "Projects"),
      item(""),
      data.projects.map(item)
    );
};

const floor = (
  h: H,
  data: Floor,
  model: typeof Model.Type,
  offline: boolean,
  history: AsyncResult.AsyncResult<ActivityPage, string>,
  tour?: typeof Guide.Tour.Type
) => {
  const guide = tour?.visible === true && Guide.overlay(h, tour);
  const sentry = sentryOrigin(data.org);
  const query = model.search.trim().toLowerCase();
  const nativeProjects = data.projects.filter(
    (project) => !project.includes("/")
  );
  const visible = data.tickets
    .filter(
      (t) =>
        (!model.project || t.project === model.project) &&
        `${t.key} ${t.title}`.toLowerCase().includes(query)
    )
    .toSorted((a, b) => (b.activity[0]?.at ?? 0) - (a.activity[0]?.at ?? 0));
  const selected = data.tickets.find((t) => t.key === model.selected);
  const close = Message.Select({ key: "" });
  const board = () => {
    if (data.total === 0) {
      return h.section
        .class("empty")
        .children(
          h.h2("No tickets yet"),
          nativeProjects.length
            ? h.p(
                "Assign an issue in ",
                h.b(nativeProjects.join(", ")),
                " to ",
                h.b(`#${data.team}`),
                " to start the first run."
              )
            : h.p(
                "Hand off an issue from ",
                h.b(data.projects.join(", ")),
                " to start the first run."
              ),
          nativeProjects.length > 0 &&
            external(h, `${sentry}/issues/`)
              .class("button primary")
              .children("Find an issue", icon(h, "external"))
        );
    }
    if (visible.length === 0) {
      return h.section
        .class("empty")
        .children(
          h.h2(
            data.pages > 1
              ? "No matching tickets on this page"
              : "No matching tickets"
          ),
          h.button
            .class("secondary")
            .on("click", Message.Clear())
            .children("Clear filters")
        );
    }
    return h.div.class("lanes").children(
      lanes.map((title) => {
        const rows = visible.filter((t) => lane(t) === title);
        return h.section
          .class("lane")
          .key(title)
          .attr("aria-label", title)
          .children(
            h.h2(
              icon(h, laneInfo[title].icon),
              title,
              h.span(String(rows.length))
            ),
            !rows.length && h.p.class("vacant").children(laneInfo[title].empty),
            rows.map((ticket) => card(h, ticket))
          );
      })
    );
  };
  return h.main.class("floor").children(
    h.aside
      .class("sidebar")
      .children(projects(h, data, model.project), capacity(h, data)),
    h.div.class("workspace").children(
      h.div.class("heading").children(
        h.h1(
          model.project ||
            (data.projects.length === 1 ? data.projects[0] : "All tickets")
        ),

        data.projects.length > 1 &&
          h.select
            .attr("aria-label", "Filter by project")
            .value(model.project)
            .on("change", ({ value }) => Message.Project({ value }))
            .children(
              h.option.attr("value", "").children("All projects"),
              data.projects.map((project) =>
                h.option.attr("value", project).children(project)
              )
            ),
        h.div.class("spacer"),
        data.total > 0 &&
          h.label.class("search").children(
            icon(h, "search"),
            h.input
              .attrs({
                type: "search",
                placeholder:
                  data.pages > 1 ? "Filter this page" : "Find a ticket",
                "aria-label": "Filter tickets",
                "aria-keyshortcuts": "/",
              })
              .value(model.search)
              .on("input", ({ value }) => Message.Filter({ value })),
            !model.search && h.kbd("/")
          ),
        weekly(h, data)
      ),
      board(),
      data.total > 0 &&
        h.footer(
          h.span("Times in UTC"),
          data.pages > 1 &&
            h.nav(
              data.page > 0 &&
                h.a
                  .attr("href", `/?page=${data.page - 1}`)
                  .children("Previous"),
              h.span(
                `Page ${data.page + 1} of ${data.pages} · ${data.total} tickets`
              ),
              data.page + 1 < data.pages &&
                h.a.attr("href", `/?page=${data.page + 1}`).children("Next")
            )
        )
    ),
    h.dialog
      .key("ticket")
      .modal(!!model.selected)
      .attrs({ closedby: "any", "aria-label": "Ticket details" })
      .on("cancel", close)
      .on("close", close)
      .children(
        h.header(
          h.div
            .class("identity")
            .children(
              hasText(selected?.project) &&
                h.span(icon(h, "project"), selected.project),
              h.code(model.selected)
            ),
          h.button
            .class("quiet")
            .ref(closeTicket)
            .attr("aria-label", "Close ticket")
            .on("click", close)
            .children(icon(h, "close"))
        ),
        notice(h, model.notice),
        offline &&
          h.p
            .class("notice")
            .attr("role", "status")
            .children("Reconnecting… Actions are paused."),
        selected
          ? detail(h, selected, sentry, model, offline, history)
          : h.section
              .class("empty")
              .children(
                h.h2("Ticket no longer on this page"),
                h.p("Check the next page for this ticket.")
              ),
        selected && guide
      ),
    !selected && guide
  );
};

const workflow = (h: H, ticket: TicketRow) => {
  const currentStep = () => {
    if (ticket.phase === "pr_open") {
      return 3;
    }
    if (ticket.step === "reviewing" || ticket.step === "run_reviewer") {
      return 2;
    }
    if (
      ticket.phase === "fixing" ||
      ticket.phase === "waiting_slot_and_spend"
    ) {
      return 1;
    }
    return 0;
  };
  const current = currentStep();
  const stepClass = (index: number) => {
    if (index < current) {
      return "past";
    }
    return index === current ? "now" : "future";
  };
  const names = [
    "Triage",
    ticket.goal === "instrument" ? "Instrument" : "Fix",
    "Agent review",
    "Draft PR",
  ];
  const icons = ["inbox", "fix", "review", "pull"] as const;
  return h.ol
    .class("flow")
    .attr("aria-label", "Progress")
    .children(
      names.map((name, i) =>
        h.li
          .class(stepClass(i))
          .attr("aria-current", i === current ? "step" : "false")
          .children(h.span(icon(h, i < current ? "check" : icons[i])), name)
      )
    );
};

const events: Record<string, string> = {
  assigned: "Assigned to Factory",
  alert_fired: "Received an alert",
  capacity_granted: "Capacity granted",
  evidence_gathered: "Collected evidence",
  triaged: "Finished triage",
  sandbox_ready: "Sandbox ready",
  change_submitted: "Committed changes",
  pushed: "Pushed changes",
  reviewer_passed: "Agent review passed",
  reviewer_sent_back: "Agent requested changes",
  changes_requested: "GitHub reviewer requested changes",
  ci_failed: "Checks failed",
  draft_opened: "Opened draft PR",
  pr_merged: "Merged pull request",
  pr_closed: "Closed pull request",
  issue_resolved: "Issue resolved",
  issue_regressed: "Issue regressed",
  issue_commented: "Received a comment",
  issue_ignored: "Issue ignored",
  budget_spent: "Budget reached",
  resume: "Resumed with a fresh budget",
  ignore: "Abandoned ticket",
};

const activityTime = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZone: "UTC",
});

const activity = (
  h: H,
  ticket: TicketRow,
  older: boolean,
  result: AsyncResult.AsyncResult<ActivityPage, string>
) => {
  const page = older
    ? Option.getOrUndefined(AsyncResult.value(result))
    : { entries: ticket.activity, before: ticket.before };
  const listed =
    page?.entries.reduce(
      (sum, entry) => sum + (entry.run?.costMicros ?? 0),
      0
    ) ?? 0;
  const activityRows = () => {
    if (page) {
      if (page.entries.length === 0) {
        return h.p.class("fine").children("New changes will appear here.");
      }
      return h.ol(
        page.entries.map((entry) =>
          h.li(
            h.time
              .attr("datetime", new Date(entry.at).toISOString())
              .children(activityTime.format(entry.at), " UTC"),
            h.div(
              h.b(events[entry.event] ?? states[entry.state] ?? entry.state),
              h.p
                .class("fine")
                .children(
                  `Attempt ${entry.attempt} · ${money(entry.spendMicros)} total`
                ),
              entry.run
                ? h.details
                    .class("fine")
                    .children(
                      h.summary(
                        `${entry.run.role} · ${entry.run.model} · ${money(entry.run.costMicros)}`
                      ),
                      h.p(
                        `${entry.run.provider} · version ${entry.run.version.slice(0, 8)} · ${entry.run.outcome.replaceAll("_", " ")}`
                      ),
                      h.p("Run ", h.code(entry.run.id)),
                      hasText(entry.run.commit)
                        ? h.p("Commit ", h.code(entry.run.commit.slice(0, 10)))
                        : null
                    )
                : null
            )
          )
        )
      );
    }
    return h.p
      .class("fine")
      .children(
        AsyncResult.isFailure(result) ? "Couldn’t load activity." : "Loading…"
      );
  };
  return h.details.class("activity").children(
    h.summary
      .attr("aria-live", "polite")
      .children(older ? "Earlier activity" : "Recent activity"),
    activityRows(),
    !older && ticket.spendMicros > listed
      ? h.p
          .class("fine")
          .children(
            `${money(ticket.spendMicros - listed)} of total spend is outside this activity list.`
          )
      : null,
    page?.before !== undefined &&
      h.button
        .class("secondary")
        .on("click", Message.History({ before: page.before }))
        .children("Earlier activity"),
    older &&
      h.button
        .class("quiet")
        .on("click", Message.History({ before: 0 }))
        .children("Back to latest")
  );
};

const releaseResult = (
  h: H,
  v: Verification,
  ticket: TicketRow,
  sentry: string,
  offline: boolean
) => {
  const releaseUrl = `${sentry}/releases/${encodeURIComponent(v.release)}/`;
  return h.section.class("reading").children(
    h.h2(icon(h, statusIcon(ticket)), status(ticket)),
    h.b(v.label ?? "Production", " · "),
    (demo && ticket.key !== recordedKey) || needsAcknowledgment(v)
      ? h.span(`Release ${v.release.slice(0, 8)}`)
      : external(h, releaseUrl).children(
          `Release ${v.release.slice(0, 8)}`,
          icon(h, "external")
        ),
    hasText(v.summary) && h.p(v.summary),
    h.p.class("fine").children(
      {
        regressed: `${v.failures} ${v.failures === 1 ? "request failed" : "requests failed"} the release check.${v.acknowledgedAt === undefined ? " Investigate before acknowledging." : ""}`,
        unavailable:
          "Sentry could not return the release data. Check project access.",
        insufficient:
          "The 24-hour window closed without enough evidence. Check the deployed release.",
        verified:
          v.nextCheck === undefined
            ? "Monitoring ended."
            : "Still watching for failures.",
        removed:
          "This check is no longer configured for this release. Monitoring stopped.",
        waiting:
          "The change merged. We need more requests on this release to check it.",
      }[v.status],
      v.checkedAt === undefined
        ? ""
        : ` Last read ${timestamp.format(v.checkedAt)} UTC.`,
      v.nextCheck === undefined
        ? ""
        : ` Next check ${timestamp.format(v.nextCheck)} UTC.`
    ),
    v.acknowledgedAt !== undefined &&
      h.p
        .class("fine")
        .children(`Acknowledged ${timestamp.format(v.acknowledgedAt)} UTC.`),
    needsAcknowledgment(v) &&
      (demo
        ? h.details
            .class("check-info")
            .children(
              h.summary("Inspect failed requests", icon(h, "down")),
              h.p(searchCheck)
            )
        : h.div
            .class("release-actions")
            .children(
              external(h, releaseUrl)
                .class("button primary")
                .children("Inspect release", icon(h, "external")),
              !offline &&
                post(h, "control").children(
                  ...controlFields(h, ticket),
                  h.button
                    .class("secondary")
                    .attrs(actionButton("acknowledge"))
                    .children("Acknowledge and move to Finished")
                )
            ))
  );
};

const monitorDetails = (h: H, ticket: TicketRow) => {
  const m = ticket.monitor;
  if (!m) {
    return null;
  }
  const signal = { spans: "Span", logs: "Log", metrics: "Metric" }[m.signal];
  const window =
    m.windowSeconds % 60
      ? `${m.windowSeconds}s`
      : `${m.windowSeconds / 60} min`;
  const comparisons: Record<string, string> = {
    gt: ">",
    lt: "<",
    gte: "≥",
    lte: "≤",
    eq: "=",
  };
  const thresholds = m.conditions.map(
    (c) => `${comparisons[c.type] ?? c.type} ${c.comparison}`
  );
  const observedValue = () => {
    if (m.value === null) {
      return "No reading";
    }
    if (m.aggregate === "count") {
      return `${m.value.toLocaleString()} matching ${m.signal}`;
    }
    return `${m.aggregate ?? "Observed"} ${m.value}`;
  };
  const observation = observedValue();
  return h.section
    .class("reading")
    .children(
      h.b(
        `${signal} monitor · ${window} · ${timestamp.format(new Date(m.detectedAt))} UTC`
      ),
      h.p(
        observation,
        thresholds.length ? ` · Trigger ${thresholds.join(", ")}` : ""
      ),
      ticket.missing && ticket.missing.length
        ? h.p.class("fine").children("Missing ", ticket.missing.join(" · "))
        : null
    );
};

const secureLink = (link: string | undefined) =>
  hasText(link) && URL.parse(link)?.protocol === "https:" ? link : undefined;
const pullLink = (pull: TicketRow["pull"]) =>
  hasText(pull?.url)
    ? secureLink(pull.url)
    : pull && `https://github.com/${pull.repo}/pull/${pull.number}`;

const issueLink = (ticket: TicketRow, sentry: string) => {
  if (ticket.key.includes(":")) {
    return secureLink(ticket.issueUrl);
  }
  // sentry-manual: factory-sign-in
  const permalink = URL.parse(ticket.issueUrl ?? "");
  return permalink &&
    permalink.origin === sentry &&
    permalink.pathname.startsWith("/issues/")
    ? permalink.href
    : `${sentry}/issues/?query=${encodeURIComponent(ticket.key)}`;
  // sentry-manual-end
};

const previewChange = (h: H) =>
  h.details.class("patch").children(
    h.summary
      .class("button primary")
      .children(
        h.span("Review changes"),
        h.span("Hide changes"),
        icon(h, "down")
      ),
    h.p.class("fine").children("Sample pull request · Read only"),
    checkoutChange.files.map((file) =>
      h.div
        .class("file")
        .children(
          h.h3(icon(h, "file"), file.name),
          h.pre
            .attr("tabindex", "0")
            .children(
              file.diff.map((line) =>
                h.code
                  .class(
                    line.startsWith("+") && "plus",
                    line.startsWith("-") && "minus"
                  )
                  .children(line)
              )
            )
        )
    )
  );

const reviewRequest = (h: H, ticket: TicketRow) => {
  const { pull } = ticket;
  if (!pull || !isReview(ticket)) {
    return null;
  }
  const url = pullLink(pull);
  const sample = demo && ticket.key === checkoutChange.key;
  const custom = hasText(pull.url);
  const action = () => {
    if (sample) {
      return previewChange(h);
    }
    if (!hasText(url)) {
      return h.p("The pull request link is unavailable.");
    }
    return external(h, url)
      .class("button primary")
      .children(
        custom ? `Review PR #${pull.number}` : "Review on GitHub",
        icon(h, "external")
      );
  };
  return h.section
    .class("review-request")
    .children(
      h.h2(icon(h, "pull"), "Your review is needed"),
      h.p
        .class("repo")
        .children(pull.repo, " · Draft PR #", String(pull.number)),
      h.p(
        sample
          ? checkoutChange.summary
          : "Check the proposed change and its tests. Your team decides whether to merge."
      ),
      action()
    );
};

const ticketResources = (h: H, ticket: TicketRow, sentry: string) => {
  const issue = issueLink(ticket, sentry);
  const trace = ticket.issueTraceId;
  const custom = ticket.key.includes(":");
  const { pull } = ticket;
  const url = pullLink(pull);
  const pullLabel = pull?.previous === true ? "Last PR" : "PR";
  return h.div.class("resources").children(
    pull &&
      !isReview(ticket) &&
      hasText(url) &&
      external(h, url).children(
        icon(h, "pull"),
        `${pullLabel} #${pull.number}`,
        icon(h, "external")
      ),
    hasText(url) &&
      !hasText(pull?.url) &&
      external(h, `${url}/files`).children(
        icon(h, "fix"),
        "Code and tests",
        icon(h, "external")
      ),
    hasText(issue) &&
      external(h, issue).children(
        !custom && icon(h, "sentry"),
        ticket.key.startsWith("trace:") ? "Source agent trace" : "Issue",
        icon(h, "external")
      ),
    // sentry-manual: factory-sign-in
    hasText(trace) &&
      !custom &&
      external(h, `${sentry}/explore/traces/trace/${trace}/`).children(
        icon(h, "trace"),
        "Issue trace",
        icon(h, "external")
      )
    // sentry-manual-end
  );
};

const decisions: Record<string, string> = {
  fix: "Recommended a fix",
  instrument: "Requested telemetry",
  decline: "Declined the issue",
  report: "Reported findings",
  change_submitted: "Submitted a change",
  needs_you: "Asked for help",
  sent_back: "Requested changes",
  passed: "Agent review passed",
  failed: "Run failed",
};

const roleIcons = {
  triager: "search",
  fixer: "fix",
  reviewer: "review",
} as const;
const roleLabels = { triager: "Triager", fixer: "Fixer", reviewer: "Reviewer" };
const agentRuns = (
  h: H,
  ticket: TicketRow,
  sentry: string,
  model: typeof Model.Type,
  offline: boolean
) => {
  const selection = `review:${ticket.key}:${ticket.attempt}`;
  const selected = model.drafts[selection] ?? "";
  const draft = `observation:${selection}`;
  const runs = ticket.activity
    .flatMap(({ attempt, run }) =>
      attempt === ticket.attempt && run ? [run] : []
    )
    .toReversed();
  // sentry-manual: factory-sign-in
  const conversation = `${sentry}/explore/agents/conversations/${encodeURIComponent(ticket.key)}/`;
  // sentry-manual-end
  return h.section.class("runs").children(
    h.div
      .class("split")
      .children(
        h.h2(ticket.before === undefined ? "Agent runs" : "Recent agent runs"),
        (!demo || ticket.key === recordedKey) &&
          external(h, conversation).children(
            "Agent traces",
            icon(h, "external")
          )
      ),
    runs.map((run) =>
      h.div
        .key(run.id)
        .class("run")
        .attr("data-role", run.role)
        .children(
          h.span.class("role-icon").children(icon(h, roleIcons[run.role])),
          h.div(h.b(roleLabels[run.role]), h.small(run.model)),
          h.span(decisions[run.outcome] ?? run.outcome),
          h.span(duration(run.finishedAt - run.startedAt)),
          h.span(money(run.costMicros))
        )
    ),
    runs.length === 0 &&
      h.p.class("fine").children("No recent runs for this attempt."),
    runs.length > 0 &&
      hasText(ticket.reviewBudget) &&
      h.details.class("review").children(
        h.summary("Investigate an agent run"),
        post(h, "review").children(
          hidden(h, "ticket", ticket.key),
          hidden(h, "page", params.get("page") ?? "0"),
          h.label.attr("for", "run").children("Which run?"),
          h.select
            .attrs({ id: "run", name: "run", required: "" })
            .value(selected)
            .on("change", ({ value }) =>
              Message.Draft({ id: selection, text: value })
            )
            .children(
              h.option.attr("value", "").children("Choose a run"),
              runs.map((run) =>
                h.option
                  .key(run.id)
                  .attr("value", run.id)
                  .children(
                    `${roleLabels[run.role]} · ${activityTime.format(run.startedAt)} UTC`
                  )
              )
            ),
          h.label.attr("for", "observation").children("What went wrong?"),
          h.textarea
            .attrs({
              id: "observation",
              name: "observation",
              rows: "3",
              required: "",
              maxlength: "1000",
            })
            .value(model.drafts[draft] ?? "")
            .on("input", ({ value }) =>
              Message.Draft({ id: draft, text: value })
            ),
          h.p
            .class("fine")
            .children(
              `The Factory reviews this trace in a separate ticket with a ${ticket.reviewBudget} budget. Leave out secrets and transcripts. You decide whether to merge any proposed fix.`
            ),
          !offline && h.button.class("primary").children("Start Factory review")
        )
      )
  );
};

const reviewFindings = (h: H, ticket: TicketRow) =>
  (ticket.state === "reported" || ticket.state === "declined") &&
  hasText(ticket.reviewNote) &&
  h.section
    .class("review-note")
    .children(h.h2("Review findings"), h.p(ticket.reviewNote));

const ticketSpend = (h: H, ticket: TicketRow) =>
  h.div
    .class("metadata")
    .children(
      h.span("Attempt ", h.b(String(ticket.attempt))),
      h.span(
        "Budget used ",
        h.b(money(ticket.budgetSpentMicros)),
        " of ",
        h.b(money(ticket.budgetMicros))
      ),
      h.span("Total spent ", h.b(money(ticket.spendMicros)))
    );

const detail = (
  h: H,
  ticket: TicketRow,
  sentry: string,
  model: typeof Model.Type,
  offline: boolean,
  history: AsyncResult.AsyncResult<ActivityPage, string>
) =>
  h.article
    .class("detail", ticket.verification?.status ?? ticket.state)
    .key(ticket.key)
    .children(
      h.h1(ticket.title),
      reviewRequest(h, ticket),
      ticket.state === "stuck" && controls(h, ticket, model, offline),
      !ticket.verification &&
        !isReview(ticket) &&
        ticket.state !== "stuck" &&
        h.div
          .class("current-state")
          .children(
            h.span
              .class("status")
              .children(icon(h, statusIcon(ticket)), status(ticket))
          ),
      hasText(ticket.sourceWarning) &&
        h.p.class("fine").children(ticket.sourceWarning),
      monitorDetails(h, ticket),
      ticket.verification &&
        releaseResult(h, ticket.verification, ticket, sentry, offline),
      !ticket.verification &&
        ticket.goal === "fix" &&
        (ticket.state === "merged" || ticket.state === "resolved") &&
        h.p
          .class("reading")
          .children("No production check ran for this change."),
      ticket.goal === "instrument" &&
        h.p
          .class("fine")
          .children(
            "This change adds telemetry to investigate the cause. Merging leaves the issue open."
          ),
      ticket.state === "reported" &&
        h.p
          .class("fine")
          .children("Triage chose to share findings without a code change."),
      !ticket.verification &&
        lane(ticket) !== "Finished" &&
        !isReview(ticket) &&
        workflow(h, ticket),
      (!demo || ticket.key === recordedKey) &&
        ticketResources(h, ticket, sentry),
      reviewFindings(h, ticket),
      agentRuns(h, ticket, sentry, model, offline),
      ticketSpend(h, ticket),
      activity(h, ticket, model.before > 0, history)
    );

const actionButton = (value: TicketControl["action"]) => ({
  name: "action",
  value,
});

const controlFields = (h: H, ticket: TicketRow) => [
  hidden(h, "ticket", ticket.key),
  hidden(h, "revision", ticket.revision),
  hidden(h, "page", params.get("page") ?? "0"),
];

const controls = (
  h: H,
  ticket: TicketRow,
  model: typeof Model.Type,
  offline: boolean
) => {
  const choice = `${ticket.key}:${ticket.revision}`;
  const ignoring = choice === model.confirm;
  const actions = () => {
    if (offline) {
      return h.p
        .class("fine")
        .children("Waiting for a connection to resume or ignore.");
    }
    if (ignoring) {
      return h.div.class("confirm").children(
        h.p(
          "Abandon this ticket, close its open PR, and delete its branch? The Sentry issue will stay unchanged."
        ),
        h.div.class("actions").children(
          h.button
            .class("secondary")
            .attr("type", "button")
            .on("click", Message.ConfirmIgnore({ revision: "" }))
            .children("Cancel"),
          h.button
            .class("danger")
            .attrs(actionButton("ignore"))
            .children("Abandon ticket")
        )
      );
    }
    return h.div.class("actions").children(
      h.button
        .class("quiet ignore")
        .attr("type", "button")
        .on("click", Message.ConfirmIgnore({ revision: choice }))
        .children("Ignore…"),
      h.span
        .class("fine")
        .children(`New budget of ${money(ticket.budgetMicros)}`),
      h.button
        .class("primary")
        .attrs(actionButton("resume"))
        .children(icon(h, "play"), "Resume")
    );
  };
  return (demo ? h.fieldset.attr("disabled", "") : post(h, "control"))
    .key(choice)
    .class("controls")
    .children(
      ...controlFields(h, ticket),
      h.div
        .class("reason")
        .children(
          h.span.class("signal").children(icon(h, "pause")),
          h.div(
            h.h2(status(ticket)),
            h.p(
              nonEmpty(ticket.reason) ??
                "Open the Sentry conversation for details."
            )
          )
        ),
      demo &&
        h.p
          .class("read-only")
          .children("Resume and Ignore are disabled in this read-only demo."),
      h.label
        .attr("for", "hint")
        .children("Hint for the agent ", h.span("Optional")),
      h.textarea
        .attrs({
          id: "hint",
          name: "hint",
          rows: "3",
          placeholder: "What should the agent try next?",
          maxlength: "1000",
        })
        .value(model.drafts[choice] ?? "")
        .on("input", ({ value }) => Message.Draft({ id: choice, text: value })),
      actions()
    );
};

document.addEventListener("pointerdown", () => {
  document.documentElement.dataset.pointer = "";
});
document.addEventListener("keydown", (event) => {
  delete document.documentElement.dataset.pointer;
  const field = event.target;
  if (
    event.key === "/" &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !(
      field instanceof HTMLInputElement ||
      field instanceof HTMLTextAreaElement ||
      field instanceof HTMLSelectElement
    ) &&
    !document.querySelector("dialog[open]")
  ) {
    const search = document.querySelector<HTMLInputElement>(".search input");
    if (search) {
      event.preventDefault();
      search.focus();
    }
  }
});

document.addEventListener("keydown", (event) => {
  const field = event.target;
  if (
    field instanceof HTMLButtonElement &&
    field.matches(".ticket") &&
    event.key.startsWith("Arrow")
  ) {
    const columns = Array.from(
      document.querySelectorAll(".lane"),
      (columnElement) => [
        ...columnElement.querySelectorAll<HTMLButtonElement>(".ticket"),
      ]
    ).filter((cards) => cards.length > 0);
    const column = columns.findIndex((cards) => cards.includes(field));
    const active = columns.at(column);
    if (!active || column === -1) {
      return;
    }
    const row = active.indexOf(field);
    const step = event.key === "ArrowUp" || event.key === "ArrowLeft" ? -1 : 1;
    const next = columns[column + step];
    const target =
      event.key === "ArrowUp" || event.key === "ArrowDown"
        ? active[row + step]
        : next?.[Math.min(row, next.length - 1)];
    if (target !== undefined) {
      event.preventDefault();
      target.focus();
    }
    return;
  }
  if (
    event.key !== "Enter" ||
    !(event.metaKey || event.ctrlKey) ||
    !(field instanceof HTMLTextAreaElement)
  ) {
    return;
  }
  // Pass the button so keyboard submission includes the same action as a click.
  const resume = field.form?.querySelector<HTMLButtonElement>(
    'button[value="resume"]'
  );
  if (resume) {
    event.preventDefault();
    field.form?.requestSubmit(resume);
  }
});

document.addEventListener("submit", (event) => {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) {
    return;
  }
  if (form.ariaBusy === "true") {
    event.preventDefault();
  } else {
    form.ariaBusy = "true";
  }
});
window.addEventListener("pageshow", () => {
  for (const form of document.forms) {
    form.ariaBusy = null;
  }
});

const root = document.querySelector<HTMLElement>("#app");
if (!root) {
  throw new Error("Missing factory mount point");
}
if (demo) {
  attachGuide(root);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      const dismiss = root.querySelector<HTMLButtonElement>(".tour-close");
      if (dismiss) {
        event.preventDefault();
        dismiss.click();
      }
    }
  });
}
const screen = Layer.suspend(() =>
  demo
    ? BrowserHost.mount(FactoryDemo, {}, root)
    : BrowserHost.mount(FactoryHome, {}, root).pipe(
        Layer.provide(FetchHttpClient.layer)
      )
);
Layer.launch(screen).pipe(Effect.runFork);
