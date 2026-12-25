// The agents (PRD 7, 9.3): one Durable Object per role and ticket key, each hosting pi-durable
// with PiHarness. A ticket command is one pi submission whose operation id is the command id,
// so a resent command finds its run instead of starting another. The agent wakes the ticket
// when the run settles, and the ticket polls `start` in case that call is lost. The run
// itself goes on in this object, through restarts.

import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
} from "@earendil-works/pi-durable";
import { CodingTools } from "@earendil-works/pi-durable/tools";
import { Connection, RemoteExecutionEnv } from "@earendil-works/pi-env";
import { unsafe } from "@earendil-works/pi-schema";
// sentry-manual: wake-up-in-run-trace
import * as Sentry from "@sentry/cloudflare";
// sentry-manual-end
import { PiHarness } from "agents/harness/pi";
import { Lifecycle } from "agents/lifecycle";
import { DurableObject } from "cloudflare:workers";

import { agentModels } from "../agents/models.ts";
import { program } from "../agents/program.ts";
import { REPO_DIR, REVIEW_DIR, roleExtension } from "../agents/roles.ts";
import { describeRun, finishRun } from "../agents/run.ts";
import type { Run, RunInput } from "../agents/run.ts";
import {
  asTicketKey,
  asUsdMicros,
  MICROS_PER_USD,
} from "../core/factory-types.ts";
import type {
  AgentResultByRole,
  AgentRole,
  CommandId,
  UsdMicros,
} from "../core/factory-types.ts";
import { hasText } from "../core/text.ts";
import type { AgentRunState } from "../seams/agent-runtime.ts";
import { instrumentConversation } from "../sentry/conversation-id.ts";
// sentry-manual: agent-name-per-role
import { activeRun } from "../sentry/worker.ts";
// sentry-manual-end
import { sandboxTransport } from "./sandbox-transport.ts";
import { extensionContext, factoryConfig } from "./stage.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

/** Saved when a command's run is first submitted: what the agent had spent and submitted before it. */
interface RunStart {
  readonly run?: Run;
  readonly spentBefore: number;
  readonly submissionsBefore: number;
}

interface LastSubmission<R extends AgentRole> {
  readonly count: number;
  readonly result: AgentResultByRole[R];
}

const SUBMISSION_KEY = "submission";

export abstract class AgentObject<
  R extends AgentRole,
> extends DurableObject<FactoryWorkerEnv> {
  readonly role: R;
  readonly harness: PiHarness;
  readonly #tools: readonly string[];
  readonly #model: { provider: string; id: string };
  readonly lifecycle: unknown;
  #connection: Connection | undefined;
  readonly #awaited = new Set<CommandId>();

  constructor(ctx: DurableObjectState, env: FactoryWorkerEnv, role: R) {
    super(ctx, env);
    this.role = role;
    const registry = createRegistry();
    const worker = program.workers[role];
    if (role !== "triager") {
      registry.install({
        ...CodingTools,
        tools: CodingTools.tools?.filter((tool) =>
          worker.tools.includes(tool.name)
        ),
      });
      for (const tool of factoryConfig.tools ?? []) {
        if (
          !tool.roles.includes(role) ||
          (worker.extensions && !worker.extensions.includes(tool.name))
        ) {
          continue;
        }
        registry.install(
          defineExtension({
            name: `factory-${tool.name}`,
            tools: [
              defineTool({
                name: tool.name,
                description: tool.description,
                // Pi consumes JSON Schema. defineTool validates the input with the original Zod schema.
                parameters: unsafe(
                  tool.args.toJSONSchema({ io: "input", target: "draft-7" })
                ),
                execute: async (args) => {
                  const text = await tool.execute(args, {
                    ...extensionContext(env),
                    ticketKey: asTicketKey(this.#ticketKey()),
                  });
                  return { output: [{ type: "text", text }] };
                },
              }),
            ],
          })
        );
      }
    }
    registry.install(
      roleExtension(role, (result) => this.#recordSubmission(result))
    );
    this.#tools = registry
      .snapshot()
      .tools()
      .map(({ tool }) => tool.name);
    const { model, models } = agentModels(role, env);
    this.#model = { provider: model.provider, id: model.id };
    this.harness = new PiHarness({
      harness: ({ storage, context, instrument }) =>
        Harness.open(
          storage,
          instrument({
            models,
            registry,
            // sentry-manual: conversation-id-hook
            conversationCreated: instrumentConversation(this.#ticketKey()),
            // sentry-manual-end
            ...(role === "triager" ? {} : { env: () => this.#sandboxEnv() }),
          }),
          context
        ),
      defaults: { model: this.#model, maxTurns: worker.maxTurns },
      agentName: role,
    });
    this.lifecycle = Lifecycle.install(this).use(this.harness);
  }

  /** Submits the command's run if it isn't yet, and says where it is. Safe to call again and again. */
  async start(input: RunInput): Promise<AgentRunState<R>> {
    const startKey = `run:${input.commandId}`;
    let start = await this.ctx.storage.get<RunStart>(startKey);
    if (!start) {
      // Pi keeps the model on existing sessions. Apply a stage change between commands,
      // never while polling a command that has already been submitted.
      await this.harness.session().setModel(this.#model);
      const previous = await this.#lastSubmission();
      start = {
        run: describeRun(this.role, this.#model, this.#tools, input),
        spentBefore: await this.#spentUsd(),
        submissionsBefore: previous?.count ?? 0,
      };
      await this.ctx.storage.put(startKey, start);
    }
    const submit = () =>
      this.harness.submit(input.prompt, { operationId: input.commandId });
    // sentry-manual: agent-name-per-role
    await (start.run ? activeRun.run(start.run, submit) : submit());
    const state = await this.#state(input.commandId);
    if (state.status === "running" && !this.#awaited.has(input.commandId)) {
      this.#awaited.add(input.commandId);
      void this.#wakeTicket(input.commandId);
    }
    return state;
  }

  /** Has the ticket collect the run as soon as it settles. If this call is lost, the ticket's next poll finds the result. */
  async #wakeTicket(commandId: CommandId): Promise<void> {
    try {
      // sentry-manual: wake-up-in-run-trace
      const span = Sentry.getActiveSpan() ?? null;
      // sentry-manual-end
      await this.harness.wait(commandId);
      // sentry-manual: wake-up-in-run-trace
      await Sentry.withActiveSpan(span, () =>
        this.env.TICKET.getByName(this.#ticketKey()).agentSettled(commandId)
      );
      // sentry-manual-end
    } catch {
      this.#awaited.delete(commandId);
    }
  }

  /** Stops the command's run, if it's still going. */
  async stop(commandId: CommandId): Promise<void> {
    const queued = await this.harness.pending();
    if (queued.some((operation) => operation.operationId === commandId)) {
      await this.harness.abort({ operationId: commandId });
    }
  }

  /** What a stopped or lost run finally cost, once it has settled (Capacity's collect, PRD 6.6). */
  async collect(
    commandId: CommandId
  ): Promise<{ readonly finished: boolean; readonly costMicros: UsdMicros }> {
    const state = await this.#state(commandId);
    return state.status === "running"
      ? { finished: false, costMicros: asUsdMicros(0) }
      : { finished: true, costMicros: state.costMicros };
  }

  async #state(commandId: CommandId): Promise<AgentRunState<R>> {
    // A settled run's answer is saved under its command, so a resent command gets the same one later.
    const settledKey = `settled:${commandId}`;
    const saved = await this.ctx.storage.get<AgentRunState<R>>(settledKey);
    if (saved) {
      return saved;
    }
    const state = await this.#currentState(commandId);
    if (state.status !== "running") {
      await this.ctx.storage.put(settledKey, state);
    }
    return state;
  }

  async #currentState(commandId: CommandId): Promise<AgentRunState<R>> {
    const start = await this.ctx.storage.get<RunStart>(`run:${commandId}`);
    if (!start) {
      return {
        status: "failed",
        reason: "This agent never ran the command",
        costMicros: asUsdMicros(0),
      };
    }
    const queued = await this.harness.pending();
    if (queued.some((operation) => operation.operationId === commandId)) {
      return { status: "running" };
    }
    const settled = await this.harness.wait(commandId);
    const costMicros = asUsdMicros(
      Math.max(
        0,
        Math.round(
          ((await this.#spentUsd()) - start.spentBefore) * MICROS_PER_USD
        )
      )
    );
    const submission = await this.#lastSubmission();
    if (submission && submission.count > start.submissionsBefore) {
      return {
        status: "done",
        result: submission.result,
        costMicros,
        run: start.run && finishRun(start.run, costMicros, submission.result),
      };
    }
    const why =
      settled.status === "unanswered"
        ? (settled.reason ?? "it failed")
        : "it answered without calling its submit tool";
    return {
      status: "failed",
      run: start.run && finishRun(start.run, costMicros),
      reason: `The ${this.role} ended without a result: ${why}`,
      costMicros,
    };
  }

  async #recordSubmission(result: AgentResultByRole[R]): Promise<void> {
    const previous = await this.#lastSubmission();
    const count = (previous?.count ?? 0) + 1;
    await this.ctx.storage.put(SUBMISSION_KEY, {
      count,
      result,
    } satisfies LastSubmission<R>);
  }

  #lastSubmission(): Promise<LastSubmission<R> | undefined> {
    return this.ctx.storage.get<LastSubmission<R>>(SUBMISSION_KEY);
  }

  /** Dollars this agent has spent on the ticket so far: model responses and tools. */
  async #spentUsd(): Promise<number> {
    const pi = await this.harness.pi();
    const usage = await pi.usage(BACKGROUND_CONTEXT);
    return [
      ...Object.values(usage.models),
      ...Object.values(usage.tools),
    ].reduce((sum, entry) => sum + (entry.cost?.total ?? 0), 0);
  }

  /** The ticket's sandbox as pi-durable's execution environment, over one daemon connection. */
  #sandboxEnv(): RemoteExecutionEnv {
    const key = asTicketKey(this.#ticketKey());
    this.#connection ??= new Connection({
      transport: async (token, events) => {
        if (
          Object.values(factoryConfig.loops).some(
            (loop) => loop.runner.kind === "custom"
          )
        ) {
          const { meta } = await this.env.TICKET.getByName(key).view();
          const runner = hasText(meta.loop)
            ? factoryConfig.loops[meta.loop]?.runner
            : undefined;
          if (runner?.kind === "custom") {
            const sandbox = runner.open({
              ...extensionContext(this.env),
              ticketKey: key,
            });
            if (!sandbox.connect) {
              throw new Error(
                "The pi agents need a runner with a pi-env transport"
              );
            }
            return await sandbox.connect(token, events);
          }
        }
        return await sandboxTransport(this.env.SANDBOX.getByName(key))(
          token,
          events
        );
      },
    });
    return new RemoteExecutionEnv({
      connection: this.#connection,
      id: `sandbox:${this.#ticketKey()}`,
      cwd: this.role === "reviewer" ? REVIEW_DIR : REPO_DIR,
    });
  }

  #ticketKey(): string {
    const { name } = this.ctx.id;
    if (!hasText(name)) {
      throw new Error(
        `${this.constructor.name} must be addressed by name (the ticket key)`
      );
    }
    return name;
  }
}
