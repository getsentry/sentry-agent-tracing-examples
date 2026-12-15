// Run with getsentry/sentry's Jest config so we exercise the same code as Conversations.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { OrganizationFixture } from "sentry-fixture/organization";
import { buildConversationNodes } from "sentry/views/explore/conversations/hooks/useConversation";
import { extractMessagesFromNodes } from "sentry/views/explore/conversations/utils/conversationMessages";

it("reconstructs each conversation in the order the app served it", () => {
  const conversations = JSON.parse(readFileSync(0, "utf8"));
  const prompts: string[] = [], replies: string[] = [];
  for (const { spans, turns } of conversations) {
    const { nodes } = buildConversationNodes(spans, { organization: OrganizationFixture(), markScrubbed: true });
    const messages = extractMessagesFromNodes(nodes).filter(m => m.role === "user" || m.role === "assistant");
    expect(messages).toHaveLength(turns.length * 2);
    const compare = (index: number, role: string, digest: string) => {
      const message = messages[index];
      if (message.role !== role) return "different";
      if (message.content === "") return "blank";
      return createHash("sha256").update(message.content).digest("hex") === digest ? "match" : "different";
    };
    for (const [i, turn] of turns.entries()) {
      prompts.push(compare(2 * i, "user", turn.prompt));
      replies.push(compare(2 * i + 1, "assistant", turn.reply));
    }
  }
  const status = (values: string[]) => values.every(v => v === "match") ? "match"
    : values.length === 1 && values[0] === "blank" ? "blank" : "different";
  console.log("CONVERSATIONS_RESULT", status(prompts), status(replies));
  expect(status(prompts)).toBe("match");
  expect(["match", "blank"]).toContain(status(replies));
});
