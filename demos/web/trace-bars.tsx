import { Text } from "@sentry/scraps/text";
import type { CSSProperties } from "react";

export interface Step {
  name: string;
  /** Milliseconds after the request started. */
  at: number;
  took: number;
  depth?: number;
  /** The time went to a model call. */
  model?: boolean;
}

/** Replays one recorded run: each bar appears when its step started and grows for as long as it took. */
export function TraceBars({ steps }: { steps: Step[] }) {
  const total = steps[0].took;
  return (
    <figure className="trace-bars" style={{ "--total": total } as CSSProperties}>
      <ol className="plain-list">
        {steps.map(({ name, at, took, depth = 0, model }, index) => (
          <li key={index} data-model={model} style={{ "--at": at, "--took": took, "--depth": depth } as CSSProperties}>
            <Text size="sm">{name}</Text>
          </li>
        ))}
      </ol>
      <Text as="div" size="sm" variant="muted">
        <figcaption>A recorded run: {(total / 1000).toFixed(1)} s. Model calls are purple.</figcaption>
      </Text>
    </figure>
  );
}
