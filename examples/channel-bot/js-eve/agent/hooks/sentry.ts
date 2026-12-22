import * as Sentry from "@sentry/node"; // sentry-manual: slack-user, conversation-on-errors
import { defineHook } from "eve/hooks";
import { slackUserId } from "../lib/conversation";

export default defineHook({
  events: {
    "model.started": (_event, ctx) => {
      const user = slackUserId(ctx.session.id);
      const scope = Sentry.getIsolationScope(); // sentry-manual: slack-user, conversation-on-errors
      scope.setTag("gen_ai.conversation.id", ctx.session.id); // sentry-manual: conversation-on-errors
      scope.setUser(user ? { id: user } : null); // sentry-manual: slack-user
    },
  },
});
