# syntax=docker/dockerfile:1
# Runs examples/chat/js-ai-sdk. The patch holds everything that differs from the repository:
# the address under /storefront, the "demo" environment and a link from the chat to Sentry.
FROM node:24-slim AS build
WORKDIR /app
RUN npm install --global pnpm@12 && apt-get update && apt-get install --yes --no-install-recommends patch
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY --exclude=node_modules --exclude=.next --exclude=.env* . .
RUN patch --strip=1 <<'PATCH'
--- a/components/assistant/assistant.tsx
+++ b/components/assistant/assistant.tsx
@@ -9,5 +9,5 @@ import { Fragment, useState } from "react";
 import { AssistantChat } from "./chat";
 
-const transport = new DefaultChatTransport({ api: "/api/chat" });
+const transport = new DefaultChatTransport({ api: "/storefront/api/chat" });
 
 export function Assistant() {
@@ -15,5 +15,5 @@ export function Assistant() {
   // Chat state lives here, outside the dialog, so closing the panel
   // (e.g. to visit a recommended product) keeps the conversation.
-  const { messages, status, error, sendMessage, stop } =
+  const { id, messages, status, error, sendMessage, stop } =
     useChat<AssistantUIMessage>({ transport });
 
@@ -68,4 +68,20 @@ export function Assistant() {
                 onNavigate={() => setIsOpen(false)}
               />
+              <p className="mt-3 text-xs text-neutral-600 dark:text-neutral-400">
+                {messages.some(({ id, role }) => role === "assistant" && !id.startsWith("limit")) ? (
+                  <>
+                    <a
+                      href={`https://sentry-developer-experience.sentry.io/explore/conversations/${id}/`}
+                      className="text-blue-600 underline dark:text-blue-400"
+                      target="_blank"
+                    >
+                      Open this chat in Sentry
+                    </a>
+                    . New messages take about a minute to appear.
+                  </>
+                ) : (
+                  "Sentry records what you write here."
+                )}
+              </p>
             </Dialog.Panel>
           </Transition.Child>
--- a/lib/db/data.ts
+++ b/lib/db/data.ts
@@ -35,5 +35,5 @@ function product(seed: ProductSeed): ProductRow {
   const money = { amount, currencyCode: CURRENCY };
   const images = Array.from({ length: seed.imageCount ?? 1 }, (_, i) => ({
-    url: `/products/${seed.handle}${i === 0 ? "" : `-${i + 1}`}.jpg`,
+    url: `/storefront/products/${seed.handle}${i === 0 ? "" : `-${i + 1}`}.jpg`,
     altText: seed.title,
     width: 1200,
--- a/next.config.ts
+++ b/next.config.ts
@@ -3,4 +3,6 @@ import type { NextConfig } from "next";
 
 const nextConfig: NextConfig = {
+  basePath: "/storefront",
+  env: { SENTRY_ENVIRONMENT: "demo" },
   cacheComponents: true,
   partialPrefetching: true,
PATCH
# A DSN is public: every page of the store contains it.
ENV NEXT_PUBLIC_SENTRY_DSN=https://04c97af024e76d0e99cbf1cd36658b73@o4509446862274560.ingest.us.sentry.io/4511871724290048
RUN pnpm build && CI=true pnpm prune --prod

FROM node:24-slim
WORKDIR /app
COPY --from=build /app .
EXPOSE 3000
CMD ["node_modules/.bin/next", "start"]
