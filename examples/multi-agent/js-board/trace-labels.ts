const labelLimit = 256;

export function traceLabels({ baggage = "", ...headers }: Record<string, string>) {
  for (let offset = 0; offset < baggage.length; offset += labelLimit) {
    headers[`baggage.${offset / labelLimit}`] = baggage.slice(offset, offset + labelLimit);
  }
  return headers;
}

export function traceContext(labels: Record<string, string>) {
  let baggage = "";
  for (let i = 0; labels[`baggage.${i}`] !== undefined; i++) baggage += labels[`baggage.${i}`];
  return { sentryTrace: labels["sentry-trace"], baggage: baggage || undefined };
}
