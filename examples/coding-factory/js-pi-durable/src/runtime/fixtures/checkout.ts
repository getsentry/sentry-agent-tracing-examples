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
  async push() {
    return (await this.ctx.storage.get("base")) === "base";
  }
  stop() {
    return this.ctx.storage.deleteAll();
  }
}
