import type { RecordedHttpCall } from "../receiver/types.ts";
import type { CheckResult } from "./types.ts";

export function isModelInferenceCall(call: RecordedHttpCall): boolean {
  if (
    call.method !== "POST" ||
    call.upstream === "github" ||
    call.upstream === "slack" ||
    call.upstream === "sentry"
  ) {
    return false;
  }
  return /(?:^|\/)(?:chat\/completions|completions|responses|messages|embeddings|decisions|systemone|ai\/language-model|ai\/embedding-model)\/?$|:(?:generateContent|streamGenerateContent)$/.test(
    call.path,
  );
}

export function isOpenRouterCall(
  call: RecordedHttpCall,
  upstreams: Record<string, { env: string; url: string }>,
): boolean {
  if (call.upstream === "github" || call.upstream === "slack" || call.upstream === "sentry") {
    return false;
  }
  if (call.upstream === "openrouter") return true;
  const manifestUrl = upstreams[call.upstream]?.url;
  if (manifestUrl && manifestUrl.toLowerCase().includes("openrouter.ai")) return true;
  return call.targetUrl.toLowerCase().includes("openrouter.ai");
}

export function evaluateRequestRules(
  calls: RecordedHttpCall[],
  upstreams: Record<string, { env: string; url: string }>,
): CheckResult[] {
  const modelCalls = calls.filter(
    (c) => c.upstream !== "github" && c.upstream !== "slack" && c.upstream !== "sentry",
  );
  if (modelCalls.length === 0) return [];

  const cacheViolations = modelCalls.filter((call) =>
    Object.keys(call.headers).some((h) => h.toLowerCase() === "x-openrouter-cache"),
  );

  // Default to checking OpenRouter rules on "openrouter" upstream calls if present.
  const openRouterCalls = modelCalls.filter((c) => isOpenRouterCall(c, upstreams));

  const missingDataCollectionDeny = openRouterCalls.filter((c) => {
    if (c.method !== "POST") return false;
    const provider = c.jsonBody?.provider as Record<string, unknown> | undefined;
    return provider?.data_collection !== "deny";
  });

  const results: CheckResult[] = [
    {
      id: "request-no-openrouter-cache",
      level: "required",
      status: cacheViolations.length === 0 ? "pass" : "fail",
      expectedFailure: false,
      detail:
        cacheViolations.length === 0
          ? `Verified ${modelCalls.length} recorded model call(s) sent no X-OpenRouter-Cache header.`
          : `${cacheViolations.length} model call(s) sent forbidden X-OpenRouter-Cache header.`,
      spanIds: [],
    },
  ];

  if (openRouterCalls.length > 0) {
    results.push({
      id: "request-openrouter-data-collection-deny",
      level: "required",
      status: missingDataCollectionDeny.length === 0 ? "pass" : "fail",
      expectedFailure: false,
      detail:
        missingDataCollectionDeny.length === 0
          ? `All ${openRouterCalls.length} OpenRouter call(s) sent provider: { data_collection: "deny" }.`
          : `${missingDataCollectionDeny.length} OpenRouter call(s) missing provider: { data_collection: "deny" }.`,
      spanIds: [],
    });
  }

  return results;
}
