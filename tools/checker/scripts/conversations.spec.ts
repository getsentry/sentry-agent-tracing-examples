// Run with getsentry/sentry's Jest config so we exercise the same code as Conversations.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { OrganizationFixture } from "sentry-fixture/organization";
import { buildConversationNodes } from "sentry/views/explore/conversations/hooks/useConversation";
import { extractMessagesFromNodes } from "sentry/views/explore/conversations/utils/conversationMessages";

it("reads the planner's turn from the hosted response", () => {
  const { spans, turn } = JSON.parse(readFileSync(0, "utf8"));
  const { nodes } = buildConversationNodes(spans, { organization: OrganizationFixture(), markScrubbed: true });
  const messages = extractMessagesFromNodes(nodes);
  const compare = (role: string, digest: string) => {
    const turns = messages.filter(m => m.role === role);
    if (turns.length !== 1) return "different";
    if (turns[0].content === "") return "blank";
    return createHash("sha256").update(turns[0].content).digest("hex") === digest ? "match" : "different";
  };
  const prompt = compare("user", turn.prompt);
  const reply = compare("assistant", turn.reply);
  console.log("CONVERSATIONS_RESULT", prompt, reply);
  expect(prompt).toBe("match");
  expect(["match", "blank"]).toContain(reply);
});
