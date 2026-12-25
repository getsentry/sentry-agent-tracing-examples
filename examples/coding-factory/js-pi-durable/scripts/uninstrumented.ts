// The fixture keeps the same application events with no telemetry backend.
export type TicketAttributes = Record<string, number | string | undefined>;

const ignore = (..._args: unknown[]): void => {
  // No destination for observations in the fixture.
};
export {
  ignore as markDelivery,
  ignore as markNote,
  ignore as markTicket,
  ignore as recordDrop,
  ignore as recordTransition,
  ignore as reportNeedsYou,
};

export const withRolloverMonitor = <T>(run: () => Promise<T>) => run();
export const instrumentFactoryDurableObject = <T>(object: T) => object;
export const instrumentWorker = <E>(
  handler: Required<Pick<ExportedHandler<E>, "fetch">>
) => handler;
export const instrumentConversation = (_key: string): undefined => {
  // Let pi-durable assign its own session IDs.
};
export const activeRun = {
  run: <T>(_run: unknown, submit: () => T) => submit(),
};
export const keepTrace =
  () =>
  <T>(work: () => T) =>
    work();
