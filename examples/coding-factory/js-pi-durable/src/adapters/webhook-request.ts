// Reading and checking a webhook request, the same for every service that signs its deliveries
// with HMAC-SHA256 (Sentry and GitHub).

/** The body's bytes, or undefined once it passes `maxBytes`. */
export async function readLimited(
  request: Request,
  maxBytes: number
): Promise<Uint8Array | undefined> {
  if (!request.body) {
    return new Uint8Array();
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** Whether `signature` (hex) is the HMAC-SHA256 of exactly these bytes. */
export async function validWebhookSignature(
  body: Uint8Array,
  signature: string,
  secret: string
): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(signature) || secret.length === 0) {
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
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  // workerd has crypto.subtle.timingSafeEqual; Node (the tests) does not.
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: Uint8Array, b: Uint8Array) => boolean;
  };
  if (subtle.timingSafeEqual) {
    return subtle.timingSafeEqual(a, b);
  }
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}
