import { IconChevron } from "@sentry/icons/chevron";
import { Tag } from "@sentry/scraps/badge";
import { Container, Flex, Stack } from "@sentry/scraps/layout";
import { Heading, Text } from "@sentry/scraps/text";

import { REPO, renderPage } from "./page";

interface Demo {
  name: string;
  path: string;
  about: string;
  stack: string[];
}

const DEMOS: Demo[] = [
  {
    name: "Ticket router",
    path: "/ticket-router/",
    about: "Sends a customer's email to the right support team, replies to it and scores the reply.",
    stack: ["JavaScript", "Fastify", "Vercel AI SDK"],
  },
  {
    name: "Storefront",
    path: "/storefront",
    about: "Chat with a store's assistant. It finds products, looks up orders and gives refunds. Order 1029 always fails.",
    stack: ["JavaScript", "Next.js", "Vercel AI SDK"],
  },
];

function DemoRow({ name, path, about, stack }: Demo) {
  return (
    <Container as="li" className="demo-row" background="primary" borderColor="primary" radius="lg" padding="xl" position="relative">
      <Flex justify="between" align="center" gap="lg 2xl" wrap="wrap">
        <Stack gap="sm">
          <Heading as="h2" size="lg">
            <a href={path}>
              {name} <IconChevron direction="right" size="xs" />
            </a>
          </Heading>
          <Text as="p" density="comfortable" textWrap="pretty">
            {about}
          </Text>
        </Stack>
        <Flex gap="xs" wrap="wrap">
          {stack.map((part) => (
            <Tag key={part} variant="muted">
              {part}
            </Tag>
          ))}
        </Flex>
      </Flex>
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
