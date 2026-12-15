import { timingSafeEqual } from "node:crypto";
// Reading and checking a webhook request, the same for every service that signs its deliveries
// with HMAC-SHA256 (Sentry and GitHub).

/** The body's bytes, or undefined once it passes `maxBytes`. */
export const readLimited = async (
  request: Request,
  maxBytes: number
): Promise<Uint8Array | undefined> => {
  if (!request.body) {
    return new Uint8Array();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const body: ReadableStream<unknown> = request.body;
  for await (const chunk of body) {
    if (!(chunk instanceof Uint8Array)) {
      throw new TypeError("Expected bytes in the webhook body");
    }
    size += chunk.byteLength;
    if (size > maxBytes) {
      return undefined;
    }
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
};

/** Whether `signature` (hex) is the HMAC-SHA256 of exactly these bytes. */
export const validWebhookSignature = async (
  body: Uint8Array,
  signature: string,
  secret: string
): Promise<boolean> => {
  if (!/^[0-9a-f]{64}$/u.test(signature) || secret.length === 0) {
    return false;
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  const expected = new TextEncoder().encode(
    [...mac].map((b) => b.toString(16).padStart(2, "0")).join("")
  );
  const given = new TextEncoder().encode(signature);
  return (
    expected.byteLength === given.byteLength && timingSafeEqual(expected, given)
  );
};
