import * as Sentry from "@sentry/node";

// A private note appears on the tool span and again in the next model call.
// sentry-manual: private-notes
function redactNotes(span) {
  delete span.attributes["gen_ai.tool.call.result"];
  const messages = span.attributes["gen_ai.input.messages"];
  if (typeof messages === "string") {
    span.attributes["gen_ai.input.messages"] = JSON.stringify(
      JSON.parse(messages).filter((message) => message.role !== "tool"),
    );
  }
  return span;
}

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  tracesSampleRate: 1.0,
  beforeSendSpan: process.argv[2] === "public-article" ? undefined : redactNotes, // sentry-manual: private-notes
});
