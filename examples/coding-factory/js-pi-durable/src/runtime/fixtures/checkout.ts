import { DurableObject } from "cloudflare:workers";

import type { RunInput } from "../../agents/run.ts";

export class Checkout extends DurableObject<{ CHECKOUT_URL: string }> {
  async start(input: RunInput) {
    const response = await fetch(this.env.CHECKOUT_URL, {
      method: "POST",
      body: JSON.stringify(input),
    });
    return await response.json();
  }
  async prepare() {
    await this.ctx.storage.put("base", "base");
    return "base";
  }
  prepareReview() {
    return this.ctx.storage.put("review", true);
  }
  async patch() {
    if ((await this.ctx.storage.get("base")) !== "base") {
      throw new Error("No checkout");
    }
    const path =
      "examples/coding-factory/js-pi-durable/src/runtime/sandbox-object.ts";
    const replay =
      "examples/coding-factory/js-pi-durable/src/runtime/sandbox-object.test.ts";
    return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-Commit the change.\n+Check the commit before submitting.\ndiff --git a/${replay} b/${replay}\n--- a/${replay}\n+++ b/${replay}\n@@ -1 +1 @@\n-  times: 1\n+  times: 2`;
  }
  async push() {
    return (await this.ctx.storage.get("base")) === "base";
  }
  stop() {
    return this.ctx.storage.deleteAll();
  }
}
