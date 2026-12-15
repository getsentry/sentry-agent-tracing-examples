import { isDeepStrictEqual } from "node:util";

import * as Alchemy from "alchemy";
import * as Provider from "alchemy/Provider";
import type { StackServices } from "alchemy/Stack";
import { isResourceState, State } from "alchemy/State";
import { Effect, Layer, Option } from "effect";
import { z } from "zod";

import {
  check,
  discover,
  identity,
  lookup,
  props,
  remove,
  write,
} from "./sentry-settings.ts";
import type { Declaration, Props } from "./sentry-settings.ts";

const outputSchema = z.object({ id: z.string(), created: z.boolean() });
type Output = z.infer<typeof outputSchema>;
type MonitorResource = Alchemy.Resource<"Factory.Monitor", Props, Output>;
type Mapping = Alchemy.Resource<"Factory.CodeMapping", Props, Output>;
const Monitor = Alchemy.Resource<MonitorResource>("Factory.Monitor");
const CodeMapping = Alchemy.Resource<Mapping>("Factory.CodeMapping");

const lifecycle = {
  read: ({ olds, output }) =>
    output
      ? lookup(olds).pipe(
          Effect.flatMap((live) => check(olds, output.id, live)),
          Effect.as(output)
        )
      : discover(olds),
  reconcile: ({ news, olds, output }) =>
    Effect.gen(function* reconcileSettings() {
      if (!output || !olds) {
        // A resource may have appeared since the plan. Never PUT over it.
        const existing = yield* discover(news);
        return existing ?? { id: yield* write(news), created: true };
      }
      const current = yield* check(olds, output.id, yield* lookup(olds));
      if (!isDeepStrictEqual(olds, news)) {
        yield* write(news, current);
      }
      return output;
    }),
  delete: ({ olds, output }) =>
    Effect.gen(function* releaseSettings() {
      if (!output.created) {
        return;
      }
      const live = yield* lookup(olds);
      if (live) {
        yield* check(olds, output.id, live);
        yield* remove(olds, output.id);
      }
    }),
} satisfies Provider.ProviderServiceInput<MonitorResource>;

const stackName = "CodingFactorySentry";
export type Setup = Record<string, Declaration>;

const binding = (p: Props) => {
  const { resource } = p;
  return {
    identity: identity(p),
    integrationId:
      resource.settings.kind === "mapping"
        ? resource.settings.integrationId
        : undefined,
    adoptedId: resource.adopt === true ? resource.remoteId : undefined,
  };
};

const declare = (org: string, settings: Setup) =>
  Effect.gen(function* declareSettings() {
    const stage = yield* Alchemy.Stage;
    const keys = new Set<string>();
    const resources = new Map<string, Props>();
    for (const [key, resource] of Object.entries(settings)) {
      const entry = props.parse({ org, resource });
      const name = identity(entry);
      if (keys.has(name)) {
        throw new Error(`Duplicate Sentry resource ${name}`);
      }
      keys.add(name);
      resources.set(key, entry);
    }

    // Alchemy probes new resources on read. It does not refresh saved rows during
    // planning, and a removed declaration has no diff hook. Check both here.
    const store = yield* Option.getOrThrow(yield* Effect.serviceOption(State));
    const scope = { stack: stackName, stage };
    for (const fqn of yield* store.list(scope)) {
      const saved = yield* store.get({ ...scope, fqn });
      if (!isResourceState(saved)) {
        continue;
      }
      const previous = saved.status === "updating" ? saved.old : saved;
      if (!previous.attr) {
        continue;
      }
      const output = outputSchema.parse(previous.attr);
      const old = props.parse(previous.props);
      const next = resources.get(saved.logicalId);
      if (!next && keys.has(identity(old))) {
        throw new Error(
          `Keep the existing logical name ${saved.logicalId} for ${identity(old)}`
        );
      }
      if (next && !isDeepStrictEqual(binding(old), binding(next))) {
        throw new Error(
          `Cannot change identity or ownership of ${saved.logicalId} in place`
        );
      }
      if (next || output.created) {
        yield* check(old, output.id, yield* lookup(old));
      }
    }
    for (const [key, p] of resources) {
      const retention = Alchemy.RemovalPolicy.retain(p.resource.adopt === true);
      yield* p.resource.settings.kind === "monitor"
        ? Monitor(key, p).pipe(retention)
        : CodeMapping(key, p).pipe(retention);
    }
    return {};
  }).pipe(Effect.orDie);

export const setupStack = (
  org: string,
  settings: Setup,
  state: Layer.Layer<State, never, StackServices>
) =>
  Alchemy.Stack(
    stackName,
    {
      providers: Layer.merge(
        Provider.succeed(Monitor, lifecycle),
        Provider.succeed(CodeMapping, lifecycle)
      ),
      state: Layer.unwrap(
        Alchemy.Stage.pipe(
          Effect.map((stage) => {
            if (stage !== "prod") {
              throw new Error("Sentry setup requires --stage prod");
            }
            return state;
          })
        )
      ),
    },
    declare(org, settings)
  );
