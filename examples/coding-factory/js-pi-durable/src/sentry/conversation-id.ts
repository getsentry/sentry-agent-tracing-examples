import { ProviderDoc } from "@earendil-works/pi-durable";
import type { HarnessOptions } from "@earendil-works/pi-durable";

type ConversationCreated = NonNullable<HarnessOptions["conversationCreated"]>;

/**
 * Stores the ticket key as the conversation's provider session id. Sentry's pi-durable
 * integration reads that id from the `pi.provider` document and sets it as
 * `gen_ai.conversation.id`, so every run of a ticket shares one Sentry Conversation.
 */
export function useTicketKeyAsConversationId(
  ticketKey: string
): ConversationCreated {
  // sentry-manual: conversation-id-hook
  return async (tx, conversation) => {
    const provider = await tx.doc(ProviderDoc, conversation.id);
    provider.sessionId = ticketKey;
  };
}
