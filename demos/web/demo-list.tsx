import { IconChevron } from "@sentry/icons/chevron";
import { Tag } from "@sentry/scraps/badge";
import { Container, Flex, Grid, Stack } from "@sentry/scraps/layout";
import { Heading, Text } from "@sentry/scraps/text";

import { REPO, renderPage } from "./page";
import { TICKET_ROUTER_RUNS } from "./recorded-runs";
import { type Step, TraceBars } from "./trace-bars";

interface Demo {
  name: string;
  path: string;
  about: string;
  stack: string[];
  /** One recorded run. */
  trace: Step[];
}

const DEMOS: Demo[] = [
  {
    name: "Ticket router",
    path: "/ticket-router/",
    about: "Sends a customer's email to the right support team, replies to it and scores the reply.",
    stack: ["JavaScript", "Fastify", "Vercel AI SDK"],
    trace: TICKET_ROUTER_RUNS.refund,
  },
];

function DemoRow({ name, path, about, stack, trace }: Demo) {
  return (
    <Container as="li" className="demo-row" background="primary" borderColor="primary" radius="lg" padding="xl" position="relative">
      <Grid columns={{ "screen:xs": "minmax(0, 1fr)", "screen:md": "minmax(0, 2fr) minmax(0, 3fr)" }} gap="xl 3xl">
        <Stack gap="md" align="start">
          <Heading as="h2" size="lg">
            <a href={path}>
              {name} <IconChevron direction="right" size="xs" />
            </a>
          </Heading>
          <Text as="p" density="comfortable" textWrap="pretty">
            {about}
          </Text>
          <Flex gap="xs" wrap="wrap">
            {stack.map((part) => (
              <Tag key={part} variant="muted">
                {part}
              </Tag>
            ))}
          </Flex>
        </Stack>
        <TraceBars steps={trace} />
      </Grid>
    </Container>
  );
}

renderPage({
  title: "Run an agent, then read its trace",
  intro: "Each demo runs one of our tracing examples with a real model and links to its trace in Sentry.",
  link: { label: "All examples", href: `${REPO}#choose-an-example` },
  children: (
    <Stack as="ul" className="plain-list" gap="md">
      {DEMOS.map((demo) => (
        <DemoRow key={demo.path} {...demo} />
      ))}
    </Stack>
  ),
});
