import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import * as Sentry from "@sentry/nextjs"; // sentry-manual: conversation-id, conversation-on-errors, demo-user, streamtext-on-error
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  isStepCount,
  streamText,
  toUIMessageStream,
} from "ai";
import { resolveModel } from "lib/ai/models";
import { createTools, type AssistantUIMessage } from "lib/ai/tools";
import { DEMO_USER } from "lib/demo-user";
import { captureTenantSnapshot, resolveTenant, runWithTenant } from "lib/tenant";

export const maxDuration = 30;

function createModelProvider() {
  return createOpenRouter({
    baseURL: process.env.MODEL_BASE_URL || "https://openrouter.ai/api/v1",
    apiKey: process.env.OPENROUTER_API_KEY || "emulate",
  });
}

const instructions =
  "You are the shopping assistant for Acme Store. " +
  "Use searchProducts to find products (search with product-type keywords " +
  'like "hoodie" or "mug", or browse a collection), getProduct for one ' +
  "specific product, and getAccountInfo for anything about the customer's " +
  "account, orders, or loyalty points. Use refundOrder when the customer " +
  "asks to refund or return an order - confirm which order first, then call " +
  "it with the order id. If refundOrder errors, apologize briefly and say " +
  "the team has been notified; never retry it. Tool results render as rich cards in " +
  "the chat, so never repeat prices or product details in your text - add " +
  "one short, helpful sentence around the cards instead. Prices are in USD. " +
  "Be concise and friendly.";

function bindStreamContext<T>(
  stream: ReadableStream<T>,
  runInSnapshot: <R>(fn: () => R) => R,
): ReadableStream<T> {
  const reader = stream.getReader();
  return new ReadableStream<T>({
    async pull(controller) {
      const { done, value } = await runInSnapshot(() => reader.read());
      if (done) {
        controller.close();
      } else {
        controller.enqueue(value);
      }
    },
    cancel(reason) {
      return runInSnapshot(() => reader.cancel(reason));
    },
  });
}

export async function POST(req: Request) {
  const body = (await req.json()) as {
    id?: string;
    tenantId?: string;
    messages: AssistantUIMessage[];
  };
  const { id, messages } = body;
  const tenant = resolveTenant(req.headers.get("x-tenant-id") ?? body.tenantId);

  return runWithTenant(tenant, async () => {
    const runInSnapshot = captureTenantSnapshot();
    const openrouter = createModelProvider();

    Sentry.setUser(DEMO_USER); // sentry-manual: demo-user
    if (id) {
      Sentry.setConversationId(id); // sentry-manual: conversation-id
      Sentry.getIsolationScope().setTag("gen_ai.conversation.id", id); // sentry-manual: conversation-on-errors
    }

    const result = streamText({
      model: openrouter.chat(resolveModel(), {
        provider: {
          data_collection: "deny",
          ...(tenant.zdr ? { zdr: true } : {}),
        },
        usage: { include: true },
      }),
      temperature: 0,
      instructions,
      messages: await convertToModelMessages(messages),
      tools: createTools(DEMO_USER.id, id),
      stopWhen: isStepCount(5),
      telemetry: {
        functionId: "shopping-assistant", // sentry-manual: function-id
      },
      onError: ({ error }) => {
        Sentry.captureException(error); // sentry-manual: streamtext-on-error
      },
    });

    const uiStream = toUIMessageStream({
      stream: result.stream,
      onError: () => "The shopping assistant hit an error. Please try again.",
    });

    return createUIMessageStreamResponse({
      stream: bindStreamContext(uiStream, runInSnapshot),
    });
  });
}
