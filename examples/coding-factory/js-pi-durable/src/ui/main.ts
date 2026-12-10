// The Worker's page until the Factory UI (setup wizard and live factory floor) lands in its
// own Step 3 pull request. It shows the stage and its setup state from the public health route.
import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { AsyncResult } from "effect/reactivity";
import { Component, Query, UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";

const Health = Schema.Struct({ stage: Schema.String, setup: Schema.String });

class GetHealth extends Query.Service<GetHealth>()("factory/GetHealth", {
  args: { refresh: Schema.Number },
  success: Health,
  staleTime: "10 seconds",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
      return () => client.get("/api/health").pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Health)), Effect.orDie);
    }),
  );
}

const HomeMessage = UiSchema.TaggedEnum({ ClickedRefresh: {} });

const FactoryHome = Html.component({
  name: "FactoryHome",
  props: Schema.Struct({}),
  model: Schema.Struct({ refresh: Schema.Number }),
  message: HomeMessage,
  queries: { health: { query: GetHealth, args: ({ model }) => ({ refresh: model.refresh }) } },
})
  .make({
    init: () => ({ refresh: 0 }),
    update: { ClickedRefresh: ($) => $.evolve({ refresh: $.model.refresh + 1 }) },
    view: (h) =>
      h.main(
        h.h1("Software factory"),
        AsyncResult.match(h.queries.health, {
          onInitial: () => h.p("Loading…"),
          onFailure: () => h.p.attr("role", "alert").children("Couldn't reach the factory."),
          onSuccess: ({ value }) => h.p(`Stage ${value.stage}, setup: ${value.setup}.`),
        }),
        h.button.on("click", HomeMessage.ClickedRefresh()).children("Refresh"),
      ),
  })
  .pipe(Component.provide(GetHealth.layer));

Layer.launch(
  Layer.suspend(() => BrowserHost.mount(FactoryHome, {}, document.getElementById("app")!)).pipe(
    Layer.provide(FetchHttpClient.layer),
  ),
).pipe(Effect.runFork);
