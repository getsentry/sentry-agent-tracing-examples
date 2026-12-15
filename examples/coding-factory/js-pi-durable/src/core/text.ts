/** The provider and stage settings treat blank strings as missing. */
export const hasText = (value: string | null | undefined): value is string =>
  typeof value === "string" && value.length > 0;
export const nonEmpty = (value: string | null | undefined) =>
  hasText(value) ? value : undefined;
