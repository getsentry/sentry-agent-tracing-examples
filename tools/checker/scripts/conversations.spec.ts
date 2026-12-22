// Run with getsentry/sentry's Jest config so we exercise the same code as Conversations.
import { messageMatches } from "../src/message-text";
import { text } from "node:stream/consumers";
import { OrganizationFixture } from "sentry-fixture/organization";
import { buildConversationNodes } from "sentry/views/explore/conversations/hooks/useConversation";
import { extractMessagesFromNodes } from "sentry/views/explore/conversations/utils/conversationMessages";

it("reconstructs each conversation in the order the app served it", async () => {
  const conversations = JSON.parse(await text(process.stdin));
  const prompts: string[] = [], replies: string[] = [];
  let expectedMessages = 0, parsedMessages = 0;
  for (const { spans, turns } of conversations) {
    const { nodes } = buildConversationNodes(spans, { organization: OrganizationFixture(), markScrubbed: true });
    const transcript = extractMessagesFromNodes(nodes).filter(m => m.role === "user" || m.role === "assistant");
    const messages = transcript.filter((m, i) =>
      !(m.role === "assistant" && m.toolCalls?.length && transcript[i + 1]?.role === "assistant"));

    expectedMessages += turns.length * 2;
    parsedMessages += messages.length;
    if (messages.length !== turns.length * 2) {
      prompts.push("different");
      replies.push("different");
      continue;
    }
    const compare = (index: number, role: string, digest: string, block?: string) => {
      const message = messages[index];
      if (message.role !== role) return "different";
      if (message.content === "") return transcript.length === 2 ? "blank" : "different";
      return messageMatches(message.content, digest, block) ? "match" : "different";
    };
    for (const [i, turn] of turns.entries()) {
      prompts.push(compare(2 * i, "user", turn.prompt, turn.block));
      replies.push(compare(2 * i + 1, "assistant", turn.reply));
    }
  }
  const status = (values: string[]) => values.every(v => v === "match") ? "match"
    : values.length === 1 && values[0] === "blank" ? "blank" : "different";
  console.log("CONVERSATIONS_RESULT", status(prompts), status(replies), parsedMessages, expectedMessages);
  expect(status(prompts)).toBe("match");
  expect(["match", "blank"]).toContain(status(replies));
});
