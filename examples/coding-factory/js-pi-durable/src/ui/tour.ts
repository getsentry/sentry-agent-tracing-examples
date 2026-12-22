import { Schema, Stream } from "effect";
import { Subscription } from "effect/ui";
import { Html } from "effect/ui/html";

import { Message } from "./board-state.ts";
import type { H, TourCommand } from "./board-state.ts";
import { fixerTrace, recordedKey } from "./demo-data.ts";
import type { Moment } from "./demo-data.ts";

type Command = typeof TourCommand.Type;
export const Tour = Schema.Struct({
  step: Schema.Number,
  visible: Schema.Boolean,
  playing: Schema.Boolean,
  elapsed: Schema.Number,
});
type State = typeof Tour.Type;
const send = (command: Command) => Message.Tour({ command });
export const nextButton = Html.ref("guide.next", "button");
const playButton = Html.ref("guide.play", "button");
const card = `[data-ticket="${recordedKey}"]`;
interface Stop {
  moment: Moment;
  target: string;
  title: string;
  body: string;
  next: string;
  seconds: number;
  link?: string;
}

export const projectPicker = ".projects, .heading select";
const tour: Stop[] = [
  {
    moment: "intake",
    target: "",
    title: "Welcome to the Factory",
    body: "The Factory turns production issues into tested code changes. Agents investigate and propose fixes. Your team decides what ships.",
    next: "Show me around",
    seconds: 8,
  },
  {
    moment: "intake",
    target: projectPicker,
    title: "One board for all your projects",
    body: "Each ticket tracks one issue. Keep all projects in view or pick one here. The columns tell you who needs to act next.",
    next: "See my role",
    seconds: 8,
  },
  {
    moment: "intake",
    target: ".lane:first-child",
    title: "When the Factory needs you",
    body: "A draft needs a human review. An agent at its spending limit needs your decision. A failed release check brings a ticket back here, too.",
    next: "Follow an issue",
    seconds: 9,
  },
  {
    moment: "intake",
    target: card,
    title: "How a ticket starts",
    body: "An alert or assignment in Sentry starts a ticket. Here we brought back an old bug in a test app. Sentry reopened the issue and the Factory started another attempt.",
    next: "Open ticket",
    seconds: 8,
  },
  {
    moment: "intake",
    target: ".detail .resources",
    title: "Start with the failing request",
    body: "The issue groups similar errors. The trace shows one request in detail. Here, the first page loaded, but all six requests for the last page failed.",
    next: "See the diagnosis",
    seconds: 10,
  },
  {
    moment: "fixing",
    target: ".detail .runs",
    title: "Triage the issue",
    body: "The code tried to read a book past the end of the list. The triager recommended a fix. With less evidence, it could ask for more telemetry instead.",
    next: "See the fix",
    seconds: 10,
  },
  {
    moment: "reviewing",
    target: ".detail .flow",
    title: "The fixer reproduces the bug",
    body: "The fixer reproduced the crash in an isolated workspace. Two new tests failed on the original code. The patch limits the results to books that exist.",
    next: "Check the review",
    seconds: 9,
  },
  {
    moment: "approved",
    target: ".detail .runs",
    title: "A separate agent checks the fix",
    body: "The reviewer can send a change back. Here it reproduced the failure and approved the patch for a draft, flagging a problem installing dependencies.",
    next: "Find the draft",
    seconds: 9,
  },
  {
    moment: "draft",
    target: card,
    title: "The ticket moved to Needs you",
    body: "The agents finished in 7 minutes and 12 seconds. A draft pull request is ready for a person to review. Nothing has shipped yet.",
    next: "Inspect the draft",
    seconds: 8,
  },
  {
    moment: "draft",
    target: ".detail .review-request",
    title: "Your team decides what ships",
    body: "Review the code and tests on GitHub. In this run, a person verified all six tests and nine checks, then merged and deployed the change.",
    next: "Track the release",
    seconds: 9,
  },
  {
    moment: "merged",
    target: card,
    title: "Why is this back in progress?",
    body: "Sentry marked the issue resolved before the new release served traffic. The Factory waits for requests on that release to check whether the fix worked.",
    next: "Check production",
    seconds: 10,
  },
  {
    moment: "checked",
    target: ".detail .reading",
    title: "Did the change work?",
    body: "All eight requests that reached the app returned the right results. Two startup failures never reached it. A failed check would send the ticket back to Needs you.",
    next: "Inspect the agents",
    seconds: 10,
  },
  {
    moment: "checked",
    target: ".detail .runs",
    title: "What did the agents do?",
    body: "This attempt cost about $0.16. Compare each agent’s time, cost and decision here. Sentry groups their model and tool calls under Agent traces.",
    next: "Look inside the fixer",
    seconds: 9,
  },
  {
    moment: "checked",
    target: ".detail .run[data-role=fixer]",
    title: "A successful run hid a shortcut",
    body: "All six tool calls reported success. The trace showed that the fixer skipped a certificate check to install packages. Giving its workspace the trusted certificate solved that in a local test.",
    link: fixerTrace,
    next: "Finish tour",
    seconds: 13,
  },
  {
    moment: "checked",
    target: ".evaluation summary",
    title: "Check the agents each week",
    body: "Release checks tell you whether a change helped users. Open Agent runs to see which agents took the most time, cost the most or needed help.",
    next: "Explore on my own",
    seconds: 0,
  },
];
const last = tour.length - 1;
export const initialTour = {
  step: 0,
  visible: true,
  playing: false,
  elapsed: 0,
};
const canResume = (state: State) =>
  !state.visible && state.step > 0 && state.step < last;
export const buttonLabel = (state: State) => {
  if (state.visible && state.step > 0) {
    return "Restart tour";
  }
  return canResume(state) ? "Resume tour" : "Tour";
};
export const current = (state: State) => tour[state.step];
const inTicket = (step: Stop) => step.target.startsWith(".detail");
export const tourTicket = (state: State) =>
  inTicket(current(state)) ? recordedKey : "";
/** Where keyboard focus goes when a step changes. The last step has no play button. */
export const focusTarget = (state: State) =>
  state.playing ? playButton : nextButton;
export const opensTicket = (state: State) => current(state).target === card;
export const pause = (state: State) => ({
  ...state,
  visible: false,
  playing: false,
});
export const navigate = (state: State, command: Command): State => {
  const { step } = state;
  switch (command) {
    case "hide": {
      return pause(state);
    }
    case "start": {
      return canResume(state)
        ? { ...initialTour, step: state.step }
        : initialTour;
    }
    case "back": {
      return { ...initialTour, step: Math.max(0, step - 1) };
    }
    case "next": {
      return step === last ? pause(state) : { ...initialTour, step: step + 1 };
    }
    case "play": {
      return { ...state, playing: !state.playing };
    }
    case "tick": {
      if (!state.playing || step === last) {
        return state;
      }
      if (state.elapsed + 1 < current(state).seconds) {
        return { ...state, elapsed: state.elapsed + 1 };
      }
      return { ...initialTour, step: step + 1, playing: step + 1 < last };
    }
    default: {
      throw new Error("Unknown tour command");
    }
  }
};
export const timer = (state: State) =>
  state.playing &&
  Subscription.make(
    "guided-tour",
    Stream.tick("1 second").pipe(
      Stream.drop(1),
      Stream.filter(() => !document.hidden),
      Stream.as(send("tick"))
    )
  );

export const overlay = (h: H, state: State) => {
  const stop = current(state);
  const intro = state.step === 0;
  const seconds =
    tour.slice(state.step).reduce((n, s) => n + s.seconds, 0) - state.elapsed;
  const watch = intro ? "Watch tour" : "Play";
  const remaining = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  return h.aside
    .class("tour-overlay")
    .attrs({
      "aria-label": "Factory tour",
      "data-step": String(state.step),
      "data-target": stop.target,
    })
    .children(
      h.div.class("tour-ring").attr("aria-hidden", "true"),
      h.div.class("tour-bubble").children(
        h.div.class("tour-top").children(
          h.span(
            intro ? "Guided tour" : `Factory tour · ${state.step} of ${last}`
          ),
          h.div.class("spacer"),
          state.step !== last &&
            h.button
              .ref(playButton)
              .class("tour-play")
              .on("click", send("play"))
              .children(
                h.span
                  .attr("aria-hidden", "true")
                  .children(state.playing ? "Ⅱ" : "▶"),
                state.playing ? "Pause" : watch,
                h.span(remaining)
              ),
          h.button
            .class("tour-close")
            .attrs({ "aria-label": "Close tour", title: "Close tour" })
            .on("click", send("hide"))
            .children("×")
        ),
        h.div.attrs({ "aria-live": "polite", "aria-atomic": "true" }).children(
          h.h2(stop.title),
          h.p(stop.body),
          stop.link !== undefined &&
            h.a
              .attrs({
                href: stop.link,
                target: "_blank",
                rel: "noopener noreferrer",
              })
              .children("Fixer trace in Sentry ↗")
        ),
        h.div.class("tour-nav").children(
          intro
            ? h.button.on("click", send("hide")).children("Skip tour")
            : h.button.on("click", send("back")).children("← Back"),
          h.button
            .ref(nextButton)
            .class("tour-next")
            .on("click", send("next"))
            .children(stop.next, state.step < last && " →")
        )
      )
    );
};
