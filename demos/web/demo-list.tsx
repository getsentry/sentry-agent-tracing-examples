import { IconArrow } from "@sentry/icons/arrow";
import { IconGithub } from "@sentry/icons/github";
import { Alert } from "@sentry/scraps/alert";
import { Button, LinkButton } from "@sentry/scraps/button";
import { Container, Flex, Grid, Stack } from "@sentry/scraps/layout";
import { Link } from "@sentry/scraps/link";
import { Heading, Text } from "@sentry/scraps/text";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { type Example, EXAMPLES, type RunInfo, TASKS } from "./examples";
import { REPO, renderPage } from "./page";
import { Clock, NO_ANSWER, TraceLinks, useHash } from "./run";

type Result = { ok: boolean; output: string; traceUrls: string[] } | { error: string; help: string };

interface Attempt {
  started: number;
  /** Missing while the example runs. */
  finished?: number;
  result?: Result;
}

async function runExample(example: string, run: string): Promise<Result> {
  try {
    const response = await fetch("/api/examples", { method: "POST", body: JSON.stringify({ example, run }) });
    const result = await response.json();
    return result.error ? { ...result, help: "Try again in a minute." } : result;
  } catch {
    return NO_ANSWER;
  }
}

function Examples() {
  const hash = useHash();
  const chosen = EXAMPLES.find(({ id }) => id === hash);
  const open = chosen ?? EXAMPLES[0];
  const [attempts, setAttempts] = useState<Record<string, Attempt>>({});
  const [announcement, setAnnouncement] = useState("");

  async function start({ id, name }: Example, run: string, info: RunInfo) {
    const key = `${id} ${run}`;
    const started = Date.now();
    setAnnouncement("");
    setAttempts((all) => ({ ...all, [key]: { started } }));
    const result = await runExample(id, run);
    setAttempts((all) => ({ ...all, [key]: { started, finished: Date.now(), result } }));
    setAnnouncement(`${name}, ${info.name}: ${"error" in result ? `${result.error}. ${result.help}` : "finished."}`);
  }

  // A phone shows the list or the chosen example. A wider screen shows both.
  return (
    <Container className="examples" background="primary" borderColor="primary" radius="lg" position="relative">
      <Grid columns={{ "screen:xs": "minmax(0, 1fr)", "screen:md": "18rem minmax(0, 1fr)" }}>
        <Stack
          as="nav"
          aria-label="Examples"
          background="secondary"
          padding="0 0 md"
          display={{ "screen:xs": chosen ? "none" : "flex", "screen:md": "flex" }}
        >
          {TASKS.map(({ task, examples }) => (
            <Stack key={task}>
              <Container padding="xl xl sm">
                <Heading as="h2" size="sm">
                  {task}
                </Heading>
              </Container>
              {examples.map(({ id, name }) => (
                <a key={id} className="list-row" href={`#${id}`} aria-current={open.id === id || undefined}>
                  <Container padding="sm xl">
                    <Text>{name}</Text>
                  </Container>
                </a>
              ))}
            </Stack>
          ))}
        </Stack>
        <Container display={{ "screen:xs": chosen ? "block" : "none", "screen:md": "block" }}>
          <OpenExample
            key={open.id}
            example={open}
            attempts={attempts}
            onRun={(run, info) => start(open, run, info)}
          />
        </Container>
      </Grid>
      <p className="screen-reader-only" role="status">
        {announcement}
      </p>
    </Container>
  );
}

interface OpenExampleProps {
  example: Example;
  attempts: Record<string, Attempt>;
  onRun: (run: string, info: RunInfo) => void;
}

function OpenExample({ example, attempts, onRun }: OpenExampleProps) {
  const { id, name, about, automatic, added, open, runs = {} } = example;
  const top = useRef<HTMLElement>(null);
  // Someone who scrolled down the list would otherwise see the middle of the example, or nothing.
  useEffect(() => {
    top.current?.scrollIntoView({ block: "nearest" });
  }, []);

  return (
    <Stack as="article" ref={top} className="open-example" gap="xl" padding={{ "screen:xs": "xl", "screen:md": "2xl" }}>
      <Container className="back" display={{ "screen:xs": "block", "screen:md": "none" }}>
        <Link to="#">
          <IconArrow direction="left" size="xs" /> All examples
        </Link>
      </Container>
      <Flex justify="between" align="start" gap="md" wrap="wrap">
        <Heading as="h2" size="lg">
          {name}
        </Heading>
        <LinkButton size="sm" href={`${REPO}/tree/main/${id.includes("/") ? "examples/" : ""}${id}`} external icon={<IconGithub />}>
          Code
        </LinkButton>
      </Flex>
      <Text as="p" density="comfortable" textWrap="pretty" style={{ maxWidth: "65ch" }}>
        {about}
      </Text>
      <Stack as="dl" className="plain-list" gap="md">
        <Fact label="Recorded automatically">{automatic}</Fact>
        <Fact label="Added in code">{added}</Fact>
      </Stack>
      {open && (
        <Flex>
          <LinkButton variant="primary" href={open.url}>
            {open.label}
          </LinkButton>
        </Flex>
      )}
      <Stack as="ul" className="plain-list">
        {Object.entries(runs).map(([run, info]) => (
          <RunRow key={run} info={info} attempt={attempts[`${id} ${run}`]} onRun={() => onRun(run, info)} />
        ))}
      </Stack>
    </Stack>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Grid columns={{ "screen:xs": "minmax(0, 1fr)", "screen:md": "11rem minmax(0, 50ch)" }} gap="xs lg">
      <dt>
        <Text variant="muted">{label}</Text>
      </dt>
      <dd>
        <Text textWrap="pretty">{children}</Text>
      </dd>
    </Grid>
  );
}

function RunRow({ info, attempt, onRun }: { info: RunInfo; attempt?: Attempt; onRun: () => void }) {
  const running = attempt !== undefined && attempt.finished === undefined;
  return (
    <Stack as="li" className="run-row" gap="lg" padding="xl 0">
      <Flex justify="between" align="center" gap="lg">
        <Stack gap="xs">
          <Text bold>{info.name}</Text>
          <Text variant="muted" textWrap="pretty">
            {info.expect}
          </Text>
          {attempt && (
            <Text variant="muted" tabular>
              <Clock {...attempt} />
            </Text>
          )}
        </Stack>
        <Button aria-label={`Run: ${info.name}`} aria-disabled={running} onClick={() => running || onRun()}>
          {running ? "Running" : attempt ? "Run again" : "Run"}
        </Button>
      </Flex>
      {attempt?.finished && attempt.result && (
        <Outcome result={attempt.result} finished={attempt.finished} noTrace={info.noTrace} />
      )}
    </Stack>
  );
}

function Outcome({ result, finished, noTrace }: { result: Result; finished: number; noTrace?: boolean }) {
  if ("error" in result) {
    return (
      <Alert variant="danger">
        <Text bold>{result.error}.</Text> {result.help}
      </Alert>
    );
  }
  const { ok, output, traceUrls } = result;
  return (
    <>
      {!ok && <Alert variant="danger">The example stopped with an error. Try it again.</Alert>}
      {output && <pre className="output">{output}</pre>}
      {traceUrls.length > 0 && <TraceLinks urls={traceUrls} finished={finished} />}
      {ok && traceUrls.length === 0 && (
        <Text variant="muted">{noTrace ? "No trace, as it should be." : "Sentry did not confirm this trace. Run it again."}</Text>
      )}
    </>
  );
}

renderPage({
  title: "Run an agent, then read its trace",
  intro: "Pick an example and run it with a real model. Then open what Sentry recorded.",
  link: { label: "All the code", href: REPO },
  children: (
    <>
      <Examples />
      <Text as="p" variant="muted">
        To open a trace, you need access to the sentry-developer-experience organization.
      </Text>
    </>
  ),
});
