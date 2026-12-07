import crypto from "node:crypto";
import { defineEmulator } from "@emulators/core";

export interface EmbeddingsCallRecord {
  seq: number;
  time: string;
  model: string;
  inputs: string[];
  dimensions: number;
  promptTokens: number;
}

export interface EmbeddingsState {
  calls: EmbeddingsCallRecord[];
}

function deterministicEmbedding(text: string, dimensions: number): number[] {
  const vector: number[] = [];
  let blockIndex = 0;
  while (vector.length < dimensions) {
    const hash = crypto
      .createHash("sha256")
      .update(`${text}#${blockIndex++}`)
      .digest();
    for (let i = 0; i + 3 < hash.length && vector.length < dimensions; i += 4) {
      const raw = hash.readInt32BE(i);
      vector.push(raw / 0x80000000);
    }
  }
  let normSq = 0;
  for (const v of vector) normSq += v * v;
  const norm = Math.sqrt(normSq) || 1;
  return vector.map((v) => Number((v / norm).toFixed(6)));
}

function normalizeInputs(input: unknown): string[] {
  if (typeof input === "string") return [input];
  if (Array.isArray(input)) {
    return input.map((item) => (typeof item === "string" ? item : JSON.stringify(item)));
  }
  return [""];
}

export const embeddingsEmulator = defineEmulator<EmbeddingsState>({
  name: "embeddings",
  state: () => ({ calls: [] }),
  setup({ app, state }) {
    const handleEmbeddings = async (c: { req: { json: <T>() => Promise<T> }; json: (body: unknown, status?: number) => Response }) => {
      const body = (await c.req.json().catch(() => ({}))) as {
        model?: string;
        input?: unknown;
        dimensions?: number;
      };
      const model = typeof body.model === "string" && body.model ? body.model : "text-embedding-3-small";
      const inputs = normalizeInputs(body.input);
      const dimensions =
        typeof body.dimensions === "number" && Number.isInteger(body.dimensions) && body.dimensions > 0
          ? body.dimensions
          : 1536;
      const totalChars = inputs.reduce((sum, s) => sum + s.length, 0);
      const promptTokens = Math.max(1, Math.ceil(totalChars / 4));

      state.calls.push({
        seq: state.calls.length + 1,
        time: new Date().toISOString(),
        model,
        inputs,
        dimensions,
        promptTokens,
      });

      return c.json({
        object: "list",
        model,
        data: inputs.map((text, index) => ({
          object: "embedding",
          index,
          embedding: deterministicEmbedding(text, dimensions),
        })),
        usage: {
          prompt_tokens: promptTokens,
          total_tokens: promptTokens,
        },
      });
    };

    app.post("/embeddings", handleEmbeddings);
    app.post("/v1/embeddings", handleEmbeddings);
    app.post("/api/v1/embeddings", handleEmbeddings);

    app.get("/_embeddings/calls", (c) => c.json(state.calls));
    app.delete("/_embeddings/calls", (c) => {
      const deleted = state.calls.length;
      state.calls = [];
      return c.json({ deleted });
    });
  },
});

export default embeddingsEmulator;
