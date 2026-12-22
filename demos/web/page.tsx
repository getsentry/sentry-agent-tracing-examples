/** What every page shares: the theme, the top bar and the footer. */

import "@sentry/scraps/theme.css";
import "./page.css";

import { IconGithub } from "@sentry/icons/github";
import { IconSentry } from "@sentry/icons/sentry";
import { LinkButton } from "@sentry/scraps/button";
import { Container, Flex, Stack } from "@sentry/scraps/layout";
import { Link } from "@sentry/scraps/link";
import { ScrapsProvider } from "@sentry/scraps/provider";
import { Heading, Text } from "@sentry/scraps/text";
import { type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";

export const REPO = "https://github.com/getsentry/sentry-agent-tracing-examples";

interface PageProps {
  title: string;
  intro: ReactNode;
  /** The demo's name in the top bar. The list has none. */
  demo?: string;
  /** The code on GitHub. */
  link: { label: string; href: string };
  children: ReactNode;
}

function Page({ title, intro, demo, link, children }: PageProps) {
  return (
    <Stack minHeight="100dvh" background="secondary">
      <Container as="header" background="primary" borderBottomColor="primary">
        <Flex align="center" justify="between" gap="md" padding="md xl" maxWidth="1120px" margin="0 auto">
          <Flex as="nav" aria-label="Breadcrumbs" align="center" gap="md">
            <IconSentry size="md" />
            {demo ? (
              <>
                <Link to="/">Agent demos</Link>
                <Text variant="muted" aria-hidden>
                  /
                </Text>
                <Text bold>{demo}</Text>
              </>
            ) : (
              <Text bold>Agent demos</Text>
            )}
          </Flex>
          <LinkButton size="sm" href={link.href} external icon={<IconGithub />}>
            {link.label}
          </LinkButton>
        </Flex>
      </Container>
      <Stack as="main" gap="2xl" width="100%" maxWidth="1120px" margin="0 auto" padding={{ "screen:xs": "xl", "screen:md": "3xl xl" }}>
        <Stack gap="md" maxWidth="68ch">
          <Heading as="h1" size="2xl" textWrap="balance">
            {title}
          </Heading>
          <Text as="p" size="lg" variant="muted" density="comfortable" textWrap="pretty">
            {intro}
          </Text>
        </Stack>
        {children}
      </Stack>
    </Stack>
  );
}

export function renderPage(props: PageProps) {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <ScrapsProvider colorScheme="system">
        <Page {...props} />
      </ScrapsProvider>
    </StrictMode>,
  );
}
