/** What every page with a Run button shares: the clock, the links to Sentry and the open item in the address. */

import { IconOpen } from "@sentry/icons/open";
import { LinkButton } from "@sentry/scraps/button";
import { Flex } from "@sentry/scraps/layout";
import { StatusIndicator } from "@sentry/scraps/statusIndicator";
import { Text } from "@sentry/scraps/text";
import { useEffect, useState, useSyncExternalStore } from "react";

/** Sentry usually shows a new trace within this time. */
const TRACE_DELAY = 65_000;
const SLOW_START = 3_000;

/** What the page says when a request never reached the demo. */
export const NO_ANSWER = {
  // An expired Okta session redirects the request to another site, which the browser blocks.
  error: "No answer from the demo",
  help: "Check your connection and try again. If that fails, reload the page to sign in.",
};

/** The time in milliseconds, updated until `done`. */
function useNow(done: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (done) return;
    const timer = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(timer);
  }, [done]);
  return now;
}

const seconds = (ms: number) => `${(Math.max(ms, 0) / 1000).toFixed(1)} s`;

/** Counts while the demo works, then says how long it took. `finished` is missing until then. */
export function Clock({ started, finished }: { started: number; finished?: number }) {
  const elapsed = useNow(finished !== undefined) - started;
  if (finished !== undefined) return `Finished in ${seconds(finished - started)}`;
  return `${seconds(elapsed)}${elapsed > SLOW_START ? ". The first run after a quiet spell also starts the app, which can take a minute." : ""}`;
}

function subscribeToHash(changed: () => void) {
  addEventListener("hashchange", changed);
  return () => removeEventListener("hashchange", changed);
}

/** The open item is in the address, so a link can point at one. */
export const useHash = () => useSyncExternalStore(subscribeToHash, () => location.hash.slice(1));

export function TraceLinks({ urls, finished }: { urls: string[]; finished: number }) {
  const [ready, setReady] = useState(() => Date.now() - finished > TRACE_DELAY);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), finished + TRACE_DELAY - Date.now());
    return () => clearTimeout(timer);
  }, [finished]);
  return (
    <Flex align="center" gap="md lg" wrap="wrap">
      {urls.map((url, index) => (
        <LinkButton key={url} variant="primary" href={url} external icon={<IconOpen />}>
          {urls.length === 1 ? "Open the trace in Sentry" : `Open trace ${index + 1}`}
        </LinkButton>
      ))}
      <Flex align="center" gap="sm">
        <StatusIndicator variant={ready ? "success" : "warning"} animationIterationCount={ready ? 1 : "infinite"} />
        <Text variant="muted">{ready ? "Ready to open." : "Sentry needs about a minute first."}</Text>
      </Flex>
    </Flex>
  );
}
