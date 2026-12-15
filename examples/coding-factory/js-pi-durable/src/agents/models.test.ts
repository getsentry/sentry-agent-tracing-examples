import { expect, test, vi } from "vitest";

import { agentModels } from "./models.ts";

test("a rejected direct call stays on its role's account even when OpenRouter is configured", async () => {
  const requests: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const { model } = (await request.json()) as { model: string };
      const { origin, pathname } = new URL(request.url);
      requests.push([
        origin + pathname,
        model,
        request.headers.get("x-api-key"),
        request.headers.get("authorization"),
      ]);
      return Response.json(
        { error: { message: "Access revoked" } },
        { status: 403 }
      );
    }
  );

  try {
    for (const role of ["triager", "fixer", "reviewer"] as const) {
      const { model, models } = agentModels(role, {
        FACTORY_MODEL_ROUTE: "direct",
        ANTHROPIC_API_KEY: "claude-only",
        OPENAI_API_KEY: "openai-only",
        OPENROUTER_API_KEY: "router-only",
        MODEL_BASE_URL: "https://router.example/v1",
      });
      await models.completeSimple(model, {
        messages: [
          { role: "user", content: "Check this fix", timestamp: Date.now() },
        ],
      });
    }
    expect(requests).toEqual([
      [
        "https://api.anthropic.com/v1/messages",
        "claude-haiku-5-5",
        "claude-only",
        null,
      ],
      [
        "https://api.anthropic.com/v1/messages",
        "claude-sonnet-5-5",
        "claude-only",
        null,
      ],
      [
        "https://api.openai.com/v1/responses",
        "gpt-6.2-sol",
        null,
        "Bearer openai-only",
      ],
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});
