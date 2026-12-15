import { Effect, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { Query } from "effect/ui";

import { ActivityPageSchema } from "../core/factory-screen.ts";

export class ReadActivity extends Query.Service<ReadActivity>()(
  "factory/Activity",
  {
    args: { ticket: Schema.String, before: Schema.Number },
    success: ActivityPageSchema,
    staleTime: "1 minute",
    error: Schema.String,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* loadActivity() {
      const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
      return ({ ticket, before }) =>
        client
          .get(
            `/api/factory/activity?ticket=${encodeURIComponent(ticket)}&before=${before}`
          )
          .pipe(
            Effect.flatMap(
              HttpClientResponse.schemaBodyJson(ActivityPageSchema)
            ),
            Effect.timeout("15 seconds"),
            Effect.mapError(() => "Couldn’t load earlier activity")
          );
    })
  );
}
