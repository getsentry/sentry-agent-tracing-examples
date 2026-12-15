import { State, StateStoreError } from "alchemy/State";
// Alchemy state in an R2 bucket, over Cloudflare's REST API.
//
// Alchemy's built-in Cloudflare state store needs an account Secrets Store, and the Sentry
// Internal account gives us no Secrets Store role. Alchemy's generic bucket store
// (alchemy/State/BucketState) only needs plain object operations, so this file supplies
// them for R2 with the same API token that deploys the Worker.
//
// R2's REST API ignores If-None-Match and If-Match, so the conditional writes the bucket
// store uses for its deploy lock are a read followed by a write here: two deploys of one
// stage that start in the same second can both take the lock. The deploy workflow's
// per-stage GitHub Actions `concurrency` group is what keeps deploys of a stage apart.
import { makeBucketState } from "alchemy/State/BucketState";
import type { BucketObjects, WriteCondition } from "alchemy/State/BucketState";
import * as Config from "effect/Config";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type * as Scope from "effect/Scope";

const API = "https://api.cloudflare.com/client/v4";

interface R2StateOptions {
  /** The bucket that holds the state. It must exist; create it once in the Cloudflare dashboard or with `wrangler r2 bucket create`. */
  readonly bucket: string;
  /** Key prefix inside the bucket. */
  readonly prefix?: string;
}

interface ListedObject {
  readonly key: string;
  readonly etag: string;
}

interface ListResult {
  readonly result: readonly ListedObject[];
  readonly result_info?: {
    readonly cursor?: string;
    readonly is_truncated?: boolean;
    readonly delimited?: readonly string[];
  };
}

const fail = (message: string, cause?: unknown) =>
  new StateStoreError({
    message: `R2 state: ${message}`,
    cause: cause instanceof Error ? cause : undefined,
  });

const makeObjects = Effect.gen(function* () {
  const accountId = yield* Config.String("CLOUDFLARE_ACCOUNT_ID");
  const token = yield* Config.Redacted("CLOUDFLARE_API_TOKEN");
  return (bucket: string): BucketObjects => {
    const base = `${API}/accounts/${accountId}/r2/buckets/${encodeURIComponent(bucket)}/objects`;
    const objectUrl = (key: string) =>
      `${base}/${key.split("/").map(encodeURIComponent).join("/")}`;

    const call = (url: string, init: RequestInit = {}) =>
      Effect.tryPromise({
        try: () =>
          fetch(url, {
            ...init,
            headers: {
              ...init.headers,
              authorization: `Bearer ${Redacted.value(token)}`,
            },
          }),
        catch: (cause) =>
          fail(`request to ${url.replace(API, "")} failed`, cause),
      });

    const read = (key: string) =>
      Effect.gen(function* () {
        const response = yield* call(objectUrl(key));
        if (response.status === 404) {
          return undefined;
        }
        if (!response.ok) {
          return yield* fail(`read ${key}: HTTP ${response.status}`);
        }
        const text = yield* Effect.promise(() => response.text());
        // The REST API quotes the ETag header, as HTTP does; the list call returns it bare.
        const version = (response.headers.get("etag") ?? "").replaceAll(
          '"',
          ""
        );
        return { text, version };
      });

    const list = (prefix: string, delimiter: boolean) =>
      Effect.gen(function* () {
        const keys: string[] = [];
        const children = new Set<string>();
        let cursor: string | undefined;
        do {
          const params = new URLSearchParams({ prefix, per_page: "1000" });
          if (delimiter) {
            params.set("delimiter", "/");
          }
          if (cursor) {
            params.set("cursor", cursor);
          }
          const response = yield* call(`${base}?${params}`);
          if (!response.ok) {
            return yield* fail(`list ${prefix}: HTTP ${response.status}`);
          }
          const body = (yield* Effect.promise(() =>
            response.json()
          )) as ListResult;
          for (const object of body.result) {
            keys.push(object.key);
          }
          for (const child of body.result_info?.delimited ?? []) {
            children.add(child);
          }
          cursor = body.result_info?.is_truncated
            ? body.result_info.cursor
            : undefined;
        } while (cursor);
        return { keys, children: [...children] };
      });

    const remove = (key: string) =>
      Effect.gen(function* () {
        const response = yield* call(objectUrl(key), { method: "DELETE" });
        // A missing key answers 404, which counts as deleted.
        if (!response.ok && response.status !== 404) {
          return yield* fail(`delete ${key}: HTTP ${response.status}`);
        }
      });

    const conditionHolds = (
      key: string,
      condition: WriteCondition | undefined
    ) =>
      condition === undefined
        ? Effect.succeed(true)
        : read(key).pipe(
            Effect.map((existing) =>
              "ifAbsent" in condition
                ? existing === undefined
                : existing?.version === condition.ifVersion
            )
          );

    return {
      listKeys: (prefix) =>
        list(prefix, false).pipe(Effect.map((found) => found.keys)),
      listChildren: (prefix) =>
        list(prefix, true).pipe(
          Effect.map((found) =>
            found.children.map((child) =>
              child.slice(prefix.length).replace(/\/$/, "")
            )
          )
        ),
      read,
      write: (key, body, condition) =>
        Effect.gen(function* () {
          if (!(yield* conditionHolds(key, condition))) {
            return undefined;
          }
          const response = yield* call(objectUrl(key), {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body,
          });
          if (!response.ok) {
            return yield* fail(`write ${key}: HTTP ${response.status}`);
          }
          const result = (yield* Effect.promise(() => response.json())) as {
            result: { etag: string };
          };
          return result.result.etag;
        }),
      delete: (key, ifVersion) =>
        Effect.gen(function* () {
          if (
            ifVersion !== undefined &&
            !(yield* conditionHolds(key, { ifVersion }))
          ) {
            return;
          }
          yield* remove(key);
        }),
      deleteMany: (keys) =>
        Effect.forEach(keys, remove, { discard: true, concurrency: 8 }),
    };
  };
});

/** An Alchemy state layer that keeps every stage's state in one R2 bucket. */
export const r2State = (options: R2StateOptions) =>
  Layer.effect(
    State,
    Effect.gen(function* () {
      // Built once, on the first state operation, as Alchemy's own stores are.
      const context = yield* Effect.context<
        Scope.Scope | SecureRandom.SecureRandom
      >();
      const make = makeBucketState({
        id: "r2",
        label: "R2",
        prefix: options.prefix,
        objects: makeObjects.pipe(
          Effect.map((make) => make(options.bucket)),
          Effect.mapError((cause) =>
            fail(`missing deploy credentials: ${cause.message}`)
          )
        ),
      }).pipe(Effect.provideContext(context), Effect.orDie);
      return yield* Effect.cached(make);
    })
  );
