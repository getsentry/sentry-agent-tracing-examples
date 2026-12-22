import { State } from "alchemy/State";
import type { CreatedResourceState } from "alchemy/State";
import { ConfigProvider, Effect, Layer } from "effect";
import { layerWebCrypto } from "effect/crypto/SecureRandom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { r2State } from "./r2-state.ts";

const row = { stack: "Demo", stage: "prod", fqn: "Factory" };
const key = "Demo/prod/Factory.json";
// Alchemy unwraps Worker secrets before it saves them, so its own encryption misses them.
const value: CreatedResourceState = {
  status: "created",
  resourceType: "Cloudflare.Worker",
  namespace: undefined,
  fqn: "Factory",
  logicalId: "Factory",
  instanceId: "1",
  providerVersion: 0,
  downstream: [],
  props: {},
  attr: {},
  bindings: [
    {
      sid: "FACTORY_KEY",
      data: { type: "secret_text", text: "a-worker-secret" },
    },
  ],
};

/** An R2 bucket behind Cloudflare's REST API. */
const bucket = new Map<string, string>();

beforeEach(() => {
  bucket.clear();
  vi.stubGlobal("fetch", (input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const [, name] = url.pathname.split("/objects/");
    if (name === undefined) {
      const prefix = url.searchParams.get("prefix") ?? "";
      const keys = [...bucket.keys()].filter((found) =>
        found.startsWith(prefix)
      );
      return Promise.resolve(
        Response.json({ result: keys.map((found) => ({ key: found })) })
      );
    }
    const object = decodeURIComponent(name);
    if (init.method === "PUT") {
      bucket.set(object, typeof init.body === "string" ? init.body : "");
      return Promise.resolve(Response.json({ result: { etag: "1" } }));
    }
    if (init.method === "DELETE") {
      bucket.delete(object);
      return Promise.resolve(Response.json({}));
    }
    const body = bucket.get(object);
    return Promise.resolve(
      body === undefined
        ? new Response(null, { status: 404 })
        : new Response(body, { headers: { etag: '"1"' } })
    );
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const withState = <A, E>(
  use: (state: {
    readonly get: Effect.Effect<unknown, unknown>;
    readonly set: Effect.Effect<unknown, unknown>;
  }) => Effect.Effect<A, E>,
  passphrase = "a long passphrase"
) =>
  Effect.runPromise(
    Effect.gen(function* openState() {
      const state = yield* yield* State;
      return yield* use({
        get: state.get(row),
        set: state.set({ ...row, value }),
      });
    }).pipe(
      Effect.provide(
        r2State({ bucket: "state" }).pipe(
          Layer.provideMerge(layerWebCrypto),
          Layer.provideMerge(
            ConfigProvider.layer(
              ConfigProvider.fromUnknown({
                CLOUDFLARE_ACCOUNT_ID: "account",
                CLOUDFLARE_API_TOKEN: "token",
                ALCHEMY_STATE_PASSPHRASE: passphrase,
              })
            )
          )
        )
      ),
      Effect.scoped
    )
  );

test("a Worker secret is unreadable in the bucket and comes back on the next deploy", async () => {
  await withState(({ set }) => set);
  expect(bucket.get(key)).toBeDefined();
  expect([...bucket.values()].join("\n")).not.toContain("a-worker-secret");

  await expect(withState(({ get }) => get)).resolves.toMatchObject({
    bindings: value.bindings,
  });
});

test("saved state opens only with its own passphrase", async () => {
  await withState(({ set }) => set);
  await expect(
    withState(({ get }) => get, "another passphrase")
  ).rejects.toThrow("Check ALCHEMY_STATE_PASSPHRASE");
});

test("state saved before encryption still loads", async () => {
  bucket.set(key, JSON.stringify(value));
  await expect(withState(({ get }) => get)).resolves.toMatchObject({
    bindings: value.bindings,
  });
});
