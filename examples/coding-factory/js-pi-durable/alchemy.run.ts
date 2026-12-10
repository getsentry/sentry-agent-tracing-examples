// Step 2 stack: one Worker on a preview stage with the three prototypes (PRD.md
// section 15). Deploy with `pnpm stage:deploy --stage pr-<N>`.
import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

export const SandboxImage = Cloudflare.Container("SandboxImage", {
  schedulingPolicy: "durable_object",
  context: `${import.meta.dirname}/container`,
});

export const ProtoToken = Alchemy.Random("ProtoToken");

export const Factory = Cloudflare.Website.EffectUI(
  "Factory",
  Effect.gen(function* () {
    const stage = yield* Alchemy.Stage;
    const protoToken = yield* ProtoToken;
    return {
      main: "src/proto/worker.ts",
      assets: { runWorkerFirst: ["/api/*"] },
      env: {
        TICKET: Cloudflare.DurableObject("TicketProto"),
        AGENT: Cloudflare.DurableObject("AgentProto"),
        SANDBOX: Cloudflare.DurableObject("SandboxProto", { containers: [SandboxImage] }),
        SENTRY_DSN: Config.Redacted("SENTRY_DSN"),
        OPENROUTER_API_KEY: Config.Redacted("OPENROUTER_API_KEY"),
        SENTRY_WEBHOOK_SECRET: Config.Redacted("SENTRY_WEBHOOK_SECRET"),
        MODEL_BASE_URL: Config.String("MODEL_BASE_URL").pipe(
          Config.withDefault("https://openrouter.ai/api/v1"),
        ),
        FACTORY_STAGE: stage,
        PROTO_TOKEN: protoToken.text,
      },
    };
  }),
);

export type FactoryEnv = Cloudflare.InferEnv<typeof Factory>;

export default Alchemy.Stack(
  "CodingFactory",
  {
    providers: Cloudflare.providers(),
    // Local state for the prototype stage: creating the remote state store needs an account
    // Secrets Store, which only an admin of the Sentry Dev account can add.
    state: Alchemy.localState(),
  },
  Effect.gen(function* () {
    const factory = yield* Factory;
    return { url: factory.url };
  }),
);
