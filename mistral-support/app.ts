import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import * as Sentry from "@sentry/node"; // sentry-manual: conversation
import { answer as defaultAnswer, history } from "./assistant.ts";

export async function runSession(readQuestion: () => Promise<string>, answer = defaultAnswer) {
  const conversationId = randomUUID();
  history.splice(1);
  Sentry.setConversationId(conversationId); // sentry-manual: conversation
  console.log(`Conversation: ${conversationId}`);
  console.log("Ask about ORD-1001 or ORD-1002. Commands: /fail, /quit");
  let failNextTurn = false;
  while (true) {
    const question = (await readQuestion()).trim();
    if (question === "/quit") return conversationId;
    if (!question) continue;
    if (question === "/fail") {
      failNextTurn = true;
      console.log("The next order lookup will fail.");
      continue;
    }
    try {
      process.stdout.write("Assistant: ");
      await answer(question, failNextTurn);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`\nRequest failed: ${message}. Ask again to retry.`);
    } finally {
      failNextTurn = false;
      await Sentry.flush(2000); // sentry-manual: conversation
    }
  }
}

if (import.meta.main) {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    await runSession(() => terminal.question("You: "));
  } finally {
    terminal.close();
    await Sentry.flush(2000); // sentry-manual: conversation
  }
}
