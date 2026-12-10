// Prototype P3's page: an Effect UI component served from the same Worker build,
// reading the ticket objects through the public status route.
import { Effect, Layer, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { AsyncResult } from "effect/reactivity";
import { Component, Query, UiSchema } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";

const Command = Schema.Struct({
  commandId: Schema.String,
  status: Schema.String,
  sends: Schema.Number,
  lastSentBy: Schema.optional(Schema.String),
});

const Ticket = Schema.Struct({
  ticketKey: Schema.String,
  alarm: Schema.NullOr(Schema.Number),
  commands: Schema.Array(Command),
});

const Status = Schema.Struct({
  stage: Schema.String,
  tickets: Schema.Array(Ticket),
});

class GetStatus extends Query.Service<GetStatus>()("factory/GetStatus", {
  args: { tickets: Schema.String, refresh: Schema.Number },
  success: Status,
  staleTime: "1 second",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
      return ({ tickets }) =>
        client
          .get(`/api/proto/status?tickets=${encodeURIComponent(tickets)}`)
          .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Status)), Effect.orDie);
    }),
  );
}

const FloorMessage = UiSchema.TaggedEnum({
  UpdatedTickets: { tickets: Schema.String },
  ClickedRefresh: {},
});

const FactoryFloor = Html.component({
  name: "FactoryFloor",
  props: Schema.Struct({ tickets: Schema.String }),
  model: Schema.Struct({ tickets: Schema.String, refresh: Schema.Number }),
  message: FloorMessage,
  queries: {
    status: {
      query: GetStatus,
      args: ({ model }) => ({ tickets: model.tickets, refresh: model.refresh }),
    },
  },
})
  .make({
    init: ($) => ({ tickets: $.props.tickets, refresh: 0 }),
    update: {
      UpdatedTickets: ($, { tickets }) => $.evolve({ tickets }),
      ClickedRefresh: ($) => $.evolve({ refresh: $.model.refresh + 1 }),
    },
    view: (h, model) =>
      h.main(
        h.h1("Software factory: prototype stage"),
        h.label.children(
          "Tickets ",
          h.input
            .value(model.tickets)
            .on("input", ({ value }) => FloorMessage.UpdatedTickets({ tickets: value })),
        ),
        h.button.on("click", FloorMessage.ClickedRefresh()).children("Refresh"),
        AsyncResult.match(h.queries.status, {
          onInitial: () => h.p("Loading…"),
          onFailure: () => h.p.attr("role", "alert").children("Couldn't load the status."),
          onSuccess: ({ value }) =>
            h.section(
              h.p(`Stage ${value.stage}`),
              h.ul.children(
                value.tickets.map((ticket) =>
                  h.li
                    .key(ticket.ticketKey)
                    .children(
                      h.strong(ticket.ticketKey),
                      ` alarm ${ticket.alarm === null ? "none" : new Date(ticket.alarm).toISOString()}`,
                      h.ul.children(
                        ticket.commands.map((command) =>
                          h.li
                            .key(command.commandId)
                            .children(
                              `${command.commandId}: ${command.status}, sent ${command.sends}x` +
                                (command.lastSentBy ? ` (last by ${command.lastSentBy})` : ""),
                            ),
                        ),
                      ),
                    ),
                ),
              ),
            ),
        }),
      ),
  })
  .pipe(Component.provide(GetStatus.layer));

const tickets = new URLSearchParams(location.search).get("tickets") ?? "PROTO-1,PROTO-2";

Layer.launch(
  Layer.suspend(() =>
    BrowserHost.mount(FactoryFloor, { tickets }, document.getElementById("app")!),
  ).pipe(Layer.provide(FetchHttpClient.layer)),
).pipe(Effect.runFork);
