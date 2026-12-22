// Alchemy state in an R2 bucket, over Cloudflare's REST API.
//
// Alchemy's built-in Cloudflare state store needs an account Secrets Store, and the Sentry
// Internal account gives us no Secrets Store role. Alchemy's generic bucket store
// (alchemy/State/BucketState) only needs plain object operations, so this file supplies
// them for R2 with the same API token that deploys the Worker.
//
// R2's REST API ignores If-None-Match and If-Match, so the conditional writes the bucket
// store uses for its deploy lock are a read followed by a write here: two deploys of one
// stage that start in the same second can both take the lock. Serialize deployments per stage,
// for example with a GitHub Actions concurrency group.
//
// Every object is encrypted as a whole. Alchemy's own passphrase encryption covers only values
// still marked as secrets, and the Worker resource unwraps its secrets before they are saved
// (alchemy 2.0.0-beta.88), so those would be readable to anyone who can read the bucket.
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "node:crypto";

import { State, StateStoreError } from "alchemy/State";
import { makeBucketState } from "alchemy/State/BucketState";
import type { BucketObjects, WriteCondition } from "alchemy/State/BucketState";
import * as Config from "effect/Config";
import type * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type * as Scope from "effect/Scope";
import { z } from "zod";

import { hasText } from "../src/core/text.ts";

const API = "https://api.cloudflare.com/client/v4";

interface R2StateOptions {
  /** The bucket that holds the state. It must exist; create it once in the Cloudflare dashboard or with `wrangler r2 bucket create`. */
  readonly bucket: string;
  /** Key prefix inside the bucket. */
  readonly prefix?: string;
}

const ListResult = z.object({
  result: z.array(z.object({ key: z.string() })),
  result_info: z
    .object({
      cursor: z.string().nullish(),
      is_truncated: z.boolean().optional(),
      delimited: z.array(z.string()).optional(),
    })
    .optional(),
});
const WriteResult = z.object({ result: z.object({ etag: z.string() }) });

const fail = (message: string, cause?: unknown) =>
  new StateStoreError({
    message: `R2 state: ${message}`,
    cause: cause instanceof Error ? cause : undefined,
  });

const SEALED = "coding-factory:sealed:1";
const CIPHER = "aes-256-gcm";

/** The key and IV for one stored object. Each write has a new salt, so neither is ever reused. */
const derive = (passphrase: string, salt: string) => {
  const bytes = scryptSync(passphrase, salt, 44);
  return { secret: bytes.subarray(0, 32), iv: bytes.subarray(32) };
};

// The object's own key is authenticated too, so one object can't stand in for another.
const authenticated = (key: string) => new TextEncoder().encode(key);

const seal = (passphrase: string, key: string, text: string) => {
  const salt = randomBytes(16).toString("base64");
  const { secret, iv } = derive(passphrase, salt);
  const cipher = createCipheriv(CIPHER, secret, iv).setAAD(authenticated(key));
  const sealed =
    cipher.update(text, "utf-8", "base64") + cipher.final("base64");
  return `${SEALED}:${salt}:${cipher.getAuthTag().toString("base64")}:${sealed}`;
};

const unseal = (passphrase: string, key: string, stored: string) => {
  // Saved before objects were encrypted. The next deploy that writes it encrypts it.
  if (!stored.startsWith(`${SEALED}:`)) {
    return stored;
  }
  const [salt = "", tag = "", sealed = ""] = stored
    .slice(SEALED.length + 1)
    .split(":");
  const { secret, iv } = derive(passphrase, salt);
  const decipher = createDecipheriv(CIPHER, secret, iv)
    .setAAD(authenticated(key))
    .setAuthTag(Uint8Array.from(atob(tag), (char) => char.codePointAt(0) ?? 0));
  return decipher.update(sealed, "base64", "utf-8") + decipher.final("utf-8");
};

const makeObjects = Effect.gen(function* openBucket() {
  const accountId = yield* Config.String("CLOUDFLARE_ACCOUNT_ID");
  const token = yield* Config.Redacted("CLOUDFLARE_API_TOKEN");
  const passphrase = Redacted.value(
    yield* Config.Redacted("ALCHEMY_STATE_PASSPHRASE")
  );
  return (bucket: string): BucketObjects => {
    const base = `${API}/accounts/${accountId}/r2/buckets/${encodeURIComponent(bucket)}/objects`;
    const objectUrl = (key: string) =>
      `${base}/${key.split("/").map(encodeURIComponent).join("/")}`;

    const call = (url: string, init: RequestInit = {}) =>
      Effect.tryPromise({
        try: () => {
          const headers = new Headers(init.headers);
          headers.set("authorization", `Bearer ${Redacted.value(token)}`);
          return fetch(url, { ...init, headers });
        },
        catch: (cause) =>
          fail(`request to ${url.replace(API, "")} failed`, cause),
      });

    const missing = undefined;
    const read = (key: string) =>
      Effect.gen(function* readObject() {
        const response = yield* call(objectUrl(key));
        if (response.status === 404) {
          return missing;
        }
        if (!response.ok) {
          return yield* fail(`read ${key}: HTTP ${response.status}`);
        }
        const stored = yield* Effect.promise(() => response.text());
        const text = yield* Effect.try({
          try: () => unseal(passphrase, key, stored),
          catch: (cause) =>
            fail(
              `cannot decrypt ${key}. Check ALCHEMY_STATE_PASSPHRASE`,
              cause
            ),
        });
        // The REST API quotes the ETag header, as HTTP does; the list call returns it bare.
        const version = (response.headers.get("etag") ?? "").replaceAll(
          '"',
          ""
        );
        return { text, version };
      });

    const list = (prefix: string, delimiter: boolean) =>
      Effect.gen(function* listObjects() {
        const keys: string[] = [];
        const children = new Set<string>();
        let cursor: string | undefined;
        do {
          const params = new URLSearchParams({ prefix, per_page: "1000" });
          if (delimiter) {
            params.set("delimiter", "/");
          }
          if (hasText(cursor)) {
            params.set("cursor", cursor);
          }
          const response = yield* call(`${base}?${params.toString()}`);
          if (!response.ok) {
            return yield* fail(`list ${prefix}: HTTP ${response.status}`);
          }
          const body = yield* Effect.tryPromise({
            try: async () => ListResult.parse(await response.json()),
            catch: (cause) => fail("invalid list response", cause),
          });
          for (const object of body.result) {
            keys.push(object.key);
          }
          for (const child of body.result_info?.delimited ?? []) {
            children.add(child);
          }
          cursor =
            body.result_info?.is_truncated === true
              ? (body.result_info.cursor ?? undefined)
              : undefined;
        } while (hasText(cursor));
        return { keys, children: [...children] };
      });

    const remove = (key: string) =>
      Effect.gen(function* deleteObject() {
        const response = yield* call(objectUrl(key), { method: "DELETE" });
        // A missing key answers 404, which counts as deleted.
        if (!response.ok && response.status !== 404) {
          yield* fail(`delete ${key}: HTTP ${response.status}`);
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
              child.slice(prefix.length).replace(/\/$/u, "")
            )
          )
        ),
      read,
      write: (key, body, condition) =>
        Effect.gen(function* writeObject() {
          if (!(yield* conditionHolds(key, condition))) {
            return missing;
          }
          const response = yield* call(objectUrl(key), {
            method: "PUT",
            headers: { "content-type": "text/plain" },
            body: seal(passphrase, key, body),
          });
          if (!response.ok) {
            return yield* fail(`write ${key}: HTTP ${response.status}`);
          }
          const result = yield* Effect.tryPromise({
            try: async () => WriteResult.parse(await response.json()),
            catch: (cause) => fail("invalid write response", cause),
          });
          return result.result.etag;
        }),
      delete: (key, ifVersion) =>
        Effect.gen(function* deleteIfUnchanged() {
          if (
            ifVersion !== undefined &&
            !(yield* conditionHolds(key, { ifVersion }))
          ) {
            return;
          }
          yield* remove(key);
        }),
      deleteMany: (keys) =>
        Effect.all(keys.map(remove), { discard: true, concurrency: 8 }),
    };
  };
});

/** An Alchemy state layer that keeps every stage's state in one R2 bucket. */
export const r2State = (options: R2StateOptions) =>
  Layer.effect(
    State,
    Effect.gen(function* loadState() {
      // Built once, on the first state operation, as Alchemy's own stores are.
      const context = yield* Effect.context<
        Scope.Scope | SecureRandom.SecureRandom
      >();
      const make = makeBucketState({
        id: "r2",
        label: "R2",
        prefix: options.prefix,
        objects: makeObjects.pipe(
          Effect.map((open) => open(options.bucket)),
          Effect.mapError((cause) =>
            fail(`missing deploy credentials: ${cause.message}`, cause)
          )
        ),
      }).pipe(Effect.provideContext(context), Effect.orDie);
      return yield* Effect.cached(make);
    })
  );
