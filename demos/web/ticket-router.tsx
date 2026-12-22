import { IconOpen } from "@sentry/icons/open";
import { Alert } from "@sentry/scraps/alert";
import { Tag } from "@sentry/scraps/badge";
import { Button, LinkButton } from "@sentry/scraps/button";
import { Container, Flex, Grid, Stack } from "@sentry/scraps/layout";
import { Separator } from "@sentry/scraps/separator";
import { StatusIndicator } from "@sentry/scraps/statusIndicator";
import { Heading, Text } from "@sentry/scraps/text";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";

import emails from "./emails.json";
import { REPO, renderPage } from "./page";
import { TICKET_ROUTER_RUNS } from "./recorded-runs";
import { TraceBars } from "./trace-bars";

/** Sentry usually shows a new trace within this time. */
const TRACE_DELAY = 65_000;
const SLOW_START = 3_000;

type EmailName = keyof typeof emails;
const NAMES = Object.keys(emails) as EmailName[];

interface Answer {
  /** `null` when the email is not for the store, so no agent ran. */
  department: string | null;
  reply: string;
  score: number | null;
  traceUrl: string;
}

interface Failure {
  error: string;
  help: string;
  /** Missing when the request never reached the demo. */
  traceUrl?: string;
}

interface Run {
  started: number;
  /** Missing while the email is on its way. */
  finished?: number;
  result?: Answer | Failure;
}

async function sendEmail(email: EmailName): Promise<Answer | Failure> {
  try {
    const response = await fetch("/api/ticket-router", { method: "POST", body: JSON.stringify({ email }) });
    const result = await response.json();
    return result.error ? { ...result, help: "The trace shows where." } : result;
  } catch {
    // An expired Okta session redirects the request to another site, which the browser blocks.
    return {
      error: "No answer from the demo",
      help: "Check your connection and send it again. If that fails, reload the page to sign in.",
    };
  }
}

/** What a screen reader says when an email finishes, even if another one is open by then. */
function describe(name: EmailName, result: Answer | Failure): string {
  const { subject } = emails[name];
  if ("error" in result) return `${subject}: ${result.error}. ${result.help}`;
  const { department, reply, score } = result;
  if (department === null) return `${subject}: no team. ${reply}`;
  return `${subject}: ${department}. ${reply} Scored ${score} out of 2.`;
}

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

function subscribeToHash(changed: () => void) {
  addEventListener("hashchange", changed);
  return () => removeEventListener("hashchange", changed);
}

/** The open email is in the address, so a link can point at one. */
function useOpenEmail(): EmailName {
  const hash = useSyncExternalStore(subscribeToHash, () => location.hash.slice(1));
  return NAMES.find((name) => name === hash) ?? NAMES[0];
}

function Inbox() {
  const open = useOpenEmail();
  const [runs, setRuns] = useState<Partial<Record<EmailName, Run>>>({});
  const [announcement, setAnnouncement] = useState("");

  async function send(name: EmailName) {
    const started = Date.now();
    setAnnouncement("");
    setRuns((all) => ({ ...all, [name]: { started } }));
    const result = await sendEmail(name);
    setRuns((all) => ({ ...all, [name]: { started, finished: Date.now(), result } }));
    setAnnouncement(describe(name, result));
  }

  return (
    <Container background="primary" borderColor="primary" radius="lg" overflow="hidden" position="relative">
      <Grid columns={{ "screen:xs": "minmax(0, 1fr)", "screen:md": "20rem minmax(0, 1fr)" }}>
        <Stack as="nav" aria-label="Emails" background="secondary">
          {NAMES.map((name) => (
            <EmailRow key={name} name={name} open={name === open} result={runs[name]?.result} />
          ))}
        </Stack>
        <OpenEmail key={open} name={open} run={runs[open]} onSend={() => send(open)} />
      </Grid>
      <p className="screen-reader-only" role="status">
        {announcement}
      </p>
    </Container>
  );
}

function EmailRow({ name, open, result }: { name: EmailName; open: boolean; result?: Answer | Failure }) {
  const { subject, body } = emails[name];
  return (
    <a className="email-row" href={`#${name}`} aria-current={open || undefined}>
      <Stack gap="xs" padding="lg xl">
        <Flex justify="between" align="center" gap="md" minHeight="20px">
          <Text bold>{subject}</Text>
          {result && <Outcome result={result} />}
        </Flex>
        <Text size="sm" variant="muted" ellipsis>
          {body}
        </Text>
      </Stack>
    </a>
  );
}

function Outcome({ result }: { result: Answer | Failure }) {
  if ("error" in result) return <Tag variant="danger">failed</Tag>;
  return <Tag variant={result.department ? "info" : "muted"}>{result.department ?? "no team"}</Tag>;
}

function OpenEmail({ name, run, onSend }: { name: EmailName; run?: Run; onSend: () => void }) {
  const { subject, body, expect } = emails[name];
  const sending = run !== undefined && run.finished === undefined;
  return (
    <Stack as="article" gap="xl" padding={{ "screen:xs": "xl", "screen:md": "2xl" }} minHeight="26rem">
      <Heading as="h2" size="lg">
        {subject}
      </Heading>
      <Text as="p" density="comfortable" textWrap="pretty" style={{ maxWidth: "65ch" }}>
        {body}
      </Text>
      <Flex align="center" gap="lg" wrap="wrap">
        <Button
          variant={run?.result ? "secondary" : "primary"}
          aria-disabled={sending}
          onClick={() => sending || onSend()}
        >
          {sending ? "Sending" : run ? "Send again" : "Send email"}
        </Button>
        <Text variant="muted" tabular>
          {run ? <Clock run={run} /> : expect}
        </Text>
      </Flex>
      {!run?.result && (
        <>
          <Separator orientation="horizontal" />
          <TraceBars steps={TICKET_ROUTER_RUNS[name]} />
        </>
      )}
      {run?.result && <Result result={run.result} />}
      {run?.finished && run.result?.traceUrl && <TraceLink url={run.result.traceUrl} finished={run.finished} />}
    </Stack>
  );
}

function Clock({ run: { started, finished, result } }: { run: Run }) {
  const elapsed = useNow(finished !== undefined) - started;
  if (finished !== undefined) return result && "error" in result ? null : `Answered in ${seconds(finished - started)}`;
  return `${seconds(elapsed)}${elapsed > SLOW_START ? ". The first email after a quiet spell also starts the app." : ""}`;
}

function Result({ result }: { result: Answer | Failure }) {
  if ("error" in result) {
    return (
      <Alert variant="danger">
        <Text bold>{result.error}.</Text> {result.help}
      </Alert>
    );
  }
  const { department, reply, score } = result;
  return (
    <>
      <Separator orientation="horizontal" />
      <Stack as="ol" className="plain-list" gap="lg">
        <StepRow label="Team">{department ?? "None. This is not a question for the store."}</StepRow>
        <StepRow label="Reply">{reply}</StepRow>
        {department === null ? (
          <StepRow label="Agent">Not run. The app sends a fixed reply.</StepRow>
        ) : (
          <StepRow label="Score">{score} out of 2</StepRow>
        )}
      </Stack>
    </>
  );
}

function StepRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Grid as="li" columns="4rem minmax(0, 65ch)" gap="lg">
      <Text variant="muted">{label}</Text>
      <Text density="comfortable" textWrap="pretty">
        {children}
      </Text>
    </Grid>
  );
}

function TraceLink({ url, finished }: { url: string; finished: number }) {
  const [ready, setReady] = useState(() => Date.now() - finished > TRACE_DELAY);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), finished + TRACE_DELAY - Date.now());
    return () => clearTimeout(timer);
  }, [finished]);
  return (
    <Flex align="center" gap="lg" wrap="wrap">
      <LinkButton variant="primary" href={url} external icon={<IconOpen />}>
        Open the trace in Sentry
      </LinkButton>
      <Flex align="center" gap="sm">
        <StatusIndicator variant={ready ? "success" : "warning"} animationIterationCount={ready ? 1 : "infinite"} />
        <Text variant="muted">{ready ? "It should be ready now." : "Sentry needs about a minute to show it."}</Text>
      </Flex>
    </Flex>
  );
}

renderPage({
  title: "Which team should answer this email?",
  intro:
    "A model picks a team at a clothing store, that team's agent replies, and a final model call scores the reply. Send an email to run it for real, then follow every step in Sentry.",
  demo: "Ticket router",
  link: { label: "Code", href: `${REPO}/tree/main/examples/classifier/js-ai-sdk-decide` },
  children: (
    <>
      <Inbox />
      <Text as="p" variant="muted">
        To open a trace, you need access to the sentry-developer-experience organization.
      </Text>
    </>
  ),
});
