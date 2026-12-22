import { evaluate } from "../core/evaluation.ts";
import type { Run } from "../core/evaluation.ts";
import { FactoryScreenSchema } from "../core/factory-screen.ts";
import type { TicketActivity, TicketRow } from "../core/factory-screen.ts";
import { watchRelease } from "../core/production.ts";

// Only this ticket has real links. The other projects illustrate the queue.
export const recordedKey = "CODING-FACTORY-FIXTURE-PROD-F";
const day = "2026-12-17";
const at = (time: string) => Date.parse(`${day}T${time}Z`);
const budgetMicros = 5_000_000;
const previousSpend = 238_944;
const runs: Record<Run["role"], Run> = {
  triager: {
    role: "triager",
    model: "claude-haiku-5.5",
    provider: "anthropic",
    id: `${recordedKey}:a3:triager:3`,
    version: "unknown",
    startedAt: at("04:01:59"),
    finishedAt: at("04:02:04.670"),
    costMicros: 1284,
    outcome: "fix",
  },
  fixer: {
    role: "fixer",
    model: "claude-sonnet-5.5",
    provider: "anthropic",
    id: `${recordedKey}:a3:fixer:1`,
    version: "unknown",
    startedAt: at("04:02:10"),
    finishedAt: at("04:06:25.731"),
    costMicros: 80_419,
    outcome: "change_submitted",
    commit: "e2c6ec48b667e42192c5350f9cd2cfbd00f1b134",
  },
  reviewer: {
    role: "reviewer",
    model: "gpt-6.2-sol",
    provider: "openai",
    id: `${recordedKey}:a3:reviewer:1`,
    version: "unknown",
    startedAt: at("04:06:26"),
    finishedAt: at("04:08:58.573"),
    costMicros: 77_384,
    outcome: "passed",
  },
};

// sentry-manual: factory-sign-in
const org = "sentry-developer-experience";
const issueUrl = `https://${org}.sentry.io/issues/7902018823/`;
const issueTraceId = "41c859a66292428fb581b567e6a6a8b9";
export const fixerTrace = `https://${org}.sentry.io/explore/traces/trace/2409b871ae3c43b08397d3122c6d3347/`;
// sentry-manual-end

const entry = (
  event: string,
  state: string,
  time: number,
  spendMicros: number,
  run?: Run
): TicketActivity => ({ event, state, at: time, attempt: 3, spendMicros, run });

const history = [
  entry("issue_regressed", "waiting", at("04:01:50.798"), previousSpend),
  entry("capacity_granted", "triaging", at("04:01:51.089"), previousSpend),
  entry("triaged", "waiting", runs.triager.finishedAt, 240_228, runs.triager),
  entry(
    "change_submitted",
    "waiting",
    runs.fixer.finishedAt,
    320_647,
    runs.fixer
  ),
  entry(
    "reviewer_passed",
    "pr_open",
    runs.reviewer.finishedAt,
    398_031,
    runs.reviewer
  ),
  entry("draft_opened", "pr_open", at("04:09:02"), 398_031),
  entry("pr_merged", "merged", at("04:11:18.349"), 398_031),
  entry("issue_resolved", "resolved", at("04:11:24.503"), 398_031),
];
const pull = { repo: "getsentry/coding-factory-fixture", number: 10 };
const watch = watchRelease(
  "9960480ceb316624e8ad87c0381d2aced4d1b7b4",
  at("04:11:16"),
  "GET /books"
);
const snapshots = {
  intake: { events: 2, state: "triaging" },
  fixing: { events: 3, state: "fixing" },
  reviewing: { events: 4, state: "fixing", step: "reviewing" },
  approved: { events: 5, state: "pr_open" },
  draft: { events: 6, state: "pr_open", pull },
  merged: { events: 8, state: "resolved", pull, verification: watch },
  checked: {
    events: 8,
    state: "resolved",
    pull,
    verification: {
      ...watch,
      status: "verified",
      checkedAt: at("04:23:16.541"),
      nextCheck: at("04:33:16.541"),
      summary: "First page 4 correct · Last page 4 correct",
    },
  },
} as const;
export type Moment = keyof typeof snapshots;
const replay = (moment: Moment): TicketRow => {
  const { events, ...snapshot } = snapshots[moment];
  const activity = history.slice(0, events).toReversed();
  const [{ spendMicros }] = activity;
  return {
    ...snapshot,
    key: recordedKey,
    project: "books-api",
    title: "The last page of books returns a 500",
    phase: snapshot.state,
    attempt: 3,
    revision: moment,
    goal: moment === "intake" ? undefined : "fix",
    activity,
    spendMicros,
    budgetMicros,
    budgetSpentMicros: spendMicros - previousSpend,
    issueUrl,
    issueTraceId,
  };
};

const sample = (
  project: string,
  number: number,
  title: string,
  state: string,
  time: string,
  spendMicros: number,
  extra: Partial<TicketRow> = {}
): TicketRow => {
  const key = `${project.toUpperCase()}-${number}`;
  const changed = at(time);
  const activity: TicketActivity[] = [
    {
      event: state === "pr_open" ? "draft_opened" : state,
      state,
      at: changed,
      attempt: 1,
      spendMicros,
    },
  ];
  const finished = extra.verification?.startedAt ?? changed;
  let subtotal = spendMicros;
  const run = (
    role: Run["role"],
    outcome: string,
    cost: number,
    offset: number,
    duration: number,
    event: string
  ) => {
    const finishedAt = finished - offset * 1000;
    activity.push({
      event,
      state,
      at: finishedAt,
      attempt: 1,
      spendMicros: subtotal,
      run: {
        id: `${key}:a1:${role}:1`,
        role,
        model: runs[role].model,
        provider: runs[role].provider,
        version: "sample",
        costMicros: cost,
        outcome,
        finishedAt,
        startedAt: finishedAt - duration * 1000,
      },
    });
    subtotal -= cost;
  };
  if (state === "reported") {
    run("triager", "report", spendMicros, 2, 8, "triaged");
  } else if (state !== "triaging") {
    const reviewed =
      state === "pr_open" || state === "merged" || state === "resolved";
    const fixed = reviewed || state === "stuck" || extra.step === "reviewing";
    const reviewCost = reviewed ? 52_000 : 0;
    const triageCost = fixed ? 1800 : spendMicros;
    if (reviewed) {
      run("reviewer", "passed", reviewCost, 10, 84, "reviewer_passed");
    }
    if (fixed) {
      const stuck = state === "stuck";
      run(
        "fixer",
        stuck ? "needs_you" : "change_submitted",
        spendMicros - triageCost - reviewCost,
        100,
        140,
        stuck ? "budget_spent" : "change_submitted"
      );
    }
    run("triager", extra.goal ?? "fix", triageCost, 250, 9, "triaged");
  }
  return {
    key,
    project,
    title,
    state,
    phase: state,
    revision: "sample",
    attempt: 1,
    spendMicros,
    budgetMicros,
    budgetSpentMicros: spendMicros,
    activity,
    ...extra,
  };
};
export const searchCheck =
  "Both searches for an in-stock product returned HTTP 200 with an empty list. The previous release returned one match.";
export const checkoutChange = {
  key: "CHECKOUT-82",
  summary:
    "Disable the order button while checkout is in progress. The new test clicks twice and checks that only one order is sent.",
  files: [
    {
      name: "src/checkout.ts",
      diff: [
        "  async function submit() {",
        "-   await createOrder(cart);",
        "+   if (button.disabled) return;",
        "+   button.disabled = true;",
        "+   try {",
        "+     await createOrder(cart);",
        "+   } finally {",
        "+     button.disabled = false;",
        "+   }",
        "  }",
      ],
    },
    {
      name: "test/checkout.test.ts",
      diff: [
        '+ test("a double click sends one order", () => {',
        "+   const send = vi.fn();",
        "+   const button = mountCheckout(send);",
        "+   button.click();",
        "+   button.click();",
        "+   expect(send).toHaveBeenCalledTimes(1);",
        "+ });",
      ],
    },
  ],
};
const examples = [
  sample(
    "checkout",
    82,
    "A double click creates two orders",
    "pr_open",
    "03:57:31",
    213_400,
    {
      pull: { repo: "checkout", number: 182 },
    }
  ),
  sample(
    "dashboard",
    24,
    "Large CSV imports time out",
    "stuck",
    "03:42:05",
    budgetMicros,
    {
      phase: "fixing",
      step: "run_fixer",
      reason:
        "The fixer reproduced the timeout but reached the spending limit before testing a change.",
    }
  ),
  sample(
    "storefront",
    19,
    "Search results disappear after a deploy",
    "resolved",
    "03:28:17",
    357_000,
    {
      verification: {
        release: "65cb6a03",
        label: "Search",
        status: "regressed",
        failures: 2,
        startedAt: at("03:18:17"),
        checkedAt: at("03:28:17"),
        summary: "Search returned no matches for a product in stock.",
      },
    }
  ),
  sample(
    "dashboard",
    51,
    "Sign-in links expire on first use",
    "triaging",
    "03:59:51",
    0
  ),
  sample(
    "checkout",
    37,
    "PDF invoices omit the last item",
    "fixing",
    "03:58:12",
    84_500
  ),
  sample(
    "storefront",
    12,
    "Filters reset on the next page",
    "fixing",
    "03:55:32",
    122_000,
    { step: "reviewing" }
  ),
  sample(
    "checkout",
    63,
    "A retry sends a second receipt",
    "resolved",
    "03:51:10",
    190_400,
    {
      verification: {
        release: "928c3bd7",
        label: "Receipts",
        status: "verified",
        failures: 0,
        startedAt: at("02:10:00"),
        checkedAt: at("03:51:10"),
        nextCheck: at("04:51:10"),
        summary: "18 retried orders · 18 receipts",
      },
    }
  ),
  sample(
    "storefront",
    28,
    "Image uploads stall on slow connections",
    "merged",
    "03:19:21",
    161_000,
    { goal: "instrument" }
  ),
  sample(
    "dashboard",
    16,
    "Calendar sync stops during a provider outage",
    "reported",
    "02:49:13",
    2100
  ),
];
export const demoFloor = (moment: Moment) => {
  const ticket = replay(moment);
  const tickets = [ticket, ...examples];
  const evaluation = evaluate(
    ticket.verification?.checkedAt ?? ticket.activity[0].at,
    tickets.length,
    tickets.map((t) => ({
      key: t.key,
      runs: t.activity.flatMap(({ run }) => (run ? [run] : [])),
    }))
  );
  return FactoryScreenSchema.cases.Floor.make({
    org,
    stage: "Read-only demo",
    team: "factory",
    repos: [pull.repo],
    projects: ["books-api", "checkout", "dashboard", "storefront"],
    modelRoute: "direct",
    capacity: {
      dayKey: day,
      reviewSlots: 3,
      slotsHeld: tickets.filter((t) => t.state === "pr_open").length,
      dailySpendMicros: 20_000_000,
      spentTodayMicros: tickets.reduce((sum, t) => sum + t.spendMicros, 0),
      reservedMicros: 0,
      waiting: 0,
      evaluation,
    },
    tickets,
    total: tickets.length,
    page: 0,
    pages: 1,
  });
};
