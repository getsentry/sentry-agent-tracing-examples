/** The decisions: is this email for us, which team answers it, and is the reply good enough. */

import { createTypeSafeAi } from "@ai-sdk/typesafe-ai";
import { experimental_decide as decide } from "ai";

const typesafe = createTypeSafeAi({
  baseURL: process.env.MODEL_BASE_URL ?? "https://openrouter.ai/api/v1",
  apiKey: process.env.OPENROUTER_API_KEY,
  fetch: privateFetch,
});
const model = typesafe.decisionModel(process.env.DECISION_MODEL ?? "typesafe/jev-1.13");

/** Adds OpenRouter's privacy setting: only use providers that don't keep what we send. */
function privateFetch(url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const body = { ...JSON.parse(String(init?.body)), provider: { data_collection: "deny" } };
  return fetch(url, { ...init, body: JSON.stringify(body) });
}

export type Department = "billing" | "technical";

/** The team that should answer, or null when the email is not for a store's support team. */
export async function chooseDepartment(email: string): Promise<Department | null> {
  const { answers } = await decide({
    model,
    maxRetries: 0,
    state: { email },
    questions: {
      forSupport: {
        type: "boolean",
        instructions:
          "Is a customer of an online clothing store asking for help with an order, a payment, or the website?",
      },
      department: {
        type: "choice",
        instructions: "Which team should answer?",
        criteria: {
          billing: "Charges, refunds and invoices",
          technical: "Problems using the website or an account",
        },
      },
    },
  });
  return answers.forSupport.probability < 0.5 ? null : answers.department.choice;
}

/** How well the reply answers the email, from 0 (not at all) to 2 (fully). */
export async function judgeReply(email: string, reply: string): Promise<number> {
  const { answers } = await decide({
    model,
    maxRetries: 0,
    state: { email, reply },
    questions: {
      helpful: {
        type: "score",
        instructions: "Does the reply address what the customer asked for?",
        criteria: ["Ignores the request", "Addresses part of it", "Addresses all of it"],
      },
    },
  });
  return answers.helpful.score;
}
