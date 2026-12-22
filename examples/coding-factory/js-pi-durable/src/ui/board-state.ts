import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";

export const TourCommand = Schema.Literals([
  "start",
  "back",
  "next",
  "play",
  "tick",
  "hide",
]);
export const Message = UiSchema.TaggedEnum({
  Tour: { command: TourCommand },
  Select: { key: Schema.String },
  History: { before: Schema.Number },
  Dismiss: {},
  Clear: {},
  Draft: { id: Schema.String, text: Schema.String },
  Project: { value: Schema.String },
  Filter: { value: Schema.String },
  ConfirmIgnore: { revision: Schema.String },
});
export type H = Html.H<typeof Message.Type>;
export const Model = Schema.Struct({
  selected: Schema.String,
  before: Schema.Number,
  notice: Schema.String,
  project: Schema.String,
  search: Schema.String,
  confirm: Schema.String,
  drafts: Schema.Record(Schema.String, Schema.String),
});

export const initBoard = () => ({
  before: 0,
  selected: "",
  notice: "",
  project: "",
  search: "",
  confirm: "",
  drafts: {},
});
export const updateBoard = (
  model: typeof Model.Type,
  message: typeof Message.Type
): typeof Model.Type =>
  Message.match(message, {
    Tour: () => model,
    Draft: ({ id, text }) => ({
      ...model,
      drafts: { ...model.drafts, [id]: text },
    }),
    History: ({ before }) => ({ ...model, before }),
    Select: ({ key }) => ({
      ...model,
      before: 0,
      selected: key,
      confirm: "",
      notice: "",
    }),
    Clear: () => ({ ...model, project: "", search: "" }),
    Dismiss: () => ({ ...model, notice: "" }),
    Project: ({ value }) => ({ ...model, project: value }),
    Filter: ({ value }) => ({ ...model, search: value }),
    ConfirmIgnore: ({ revision }) => ({ ...model, confirm: revision }),
  });
