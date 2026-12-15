// The one-time setup wizard saves secrets in this stage only. No browser response or
// instrumented RPC carries the App key. A deploy can supply either credential instead.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";

import { DurableObject } from "cloudflare:workers";
import { z } from "zod";

import { hasText } from "../core/text.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

export interface AppKey {
  id: string;
  slug: string;
  pem: string;
}

interface Credentials {
  github?: AppKey;
  installed?: boolean;
  token?: string;
}

const KEY = "setup";
const credentialsSchema = z.object({
  github: z
    .object({ id: z.string(), slug: z.string(), pem: z.string() })
    .optional(),
  installed: z.boolean().optional(),
  token: z.string().optional(),
});
const concatenate = (...parts: Uint8Array[]) => {
  const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
};

export class SetupObject extends DurableObject<FactoryWorkerEnv> {
  #key() {
    const secret = this.env.FACTORY_ENCRYPTION_KEY;
    if (!hasText(secret) || secret.length < 32) {
      throw new Error("Missing factory encryption key");
    }
    return createHash("sha256")
      .update(secret)
      .update(`:${this.env.FACTORY_STAGE}`)
      .digest();
  }

  async credentials(): Promise<Credentials> {
    const sealed = await this.ctx.storage.get<Uint8Array>(KEY);
    if (!sealed) {
      return {};
    }
    const decipher = createDecipheriv(
      "aes-256-gcm",
      this.#key(),
      sealed.subarray(0, 12)
    );
    decipher.setAuthTag(sealed.subarray(12, 28));
    const decoded = concatenate(
      decipher.update(sealed.subarray(28)),
      decipher.final()
    );
    return credentialsSchema.parse(
      JSON.parse(new TextDecoder().decode(decoded))
    );
  }

  async #save(value: Credentials) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#key(), iv);
    const body = concatenate(
      cipher.update(JSON.stringify(value), "utf-8"),
      cipher.final()
    );
    await this.ctx.storage.put(KEY, concatenate(iv, cipher.getAuthTag(), body));
  }

  // A second browser window can't replace an already connected App or token.
  async created(app: AppKey) {
    const current = await this.credentials();
    if (!current.github) {
      await this.#save({ ...current, github: app });
    }
  }

  async installed(id: string) {
    const current = await this.credentials();
    if (current.github?.id === id) {
      await this.#save({ ...current, installed: true });
    }
  }

  async connected(token: string) {
    const current = await this.credentials();
    if (!hasText(current.token)) {
      await this.#save({ ...current, token });
    }
  }
}
