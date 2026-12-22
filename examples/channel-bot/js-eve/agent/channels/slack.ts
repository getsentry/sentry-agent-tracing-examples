import { defineSlackRenderer, slackChannel } from "eve/channels/slack";
import { rememberSlackUser } from "../lib/conversation";

const base = process.env.SLACK_API_BASE_URL;

export default slackChannel({
  api: base ? { apiBaseUrl: new URL("/api/", base).href } : undefined,
  threadContext: { since: "last-agent-reply" },
  renderers: [
    defineSlackRenderer({
      events: {
        "turn.started": async (_event, ctx, next) => {
          rememberSlackUser(ctx.session.id, ctx.channel.state.triggeringUserId);
          await next();
        },
        "call.requested": async (_event, ctx, next) => {
          rememberSlackUser(ctx.session.id, ctx.channel.state.triggeringUserId);
          await next();
        },
      },
    }),
  ],
  async onAppMention(_ctx, message) {
    return message.author?.isBot ? null : { auth: null };
  },
  async onDirectMessage(_ctx, message) {
    return message.author?.isBot ? null : { auth: null };
  },
  async onMessage(ctx, message) {
    return !message.author?.isBot && (await ctx.isSubscribed()) ? { auth: null } : null;
  },
});
