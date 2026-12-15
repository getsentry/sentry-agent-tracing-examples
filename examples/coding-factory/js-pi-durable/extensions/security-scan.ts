import { defineStep } from "../src/factory.ts";

// A narrow policy example, not a substitute for a repository's secret scanner.
export const securityScan = defineStep({
  name: "private-key-scan",
  async run({ patch }) {
    const diff = await patch();
    if (/^\+.*-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/mu.test(diff)) {
      return {
        pass: false,
        reason: "Remove the private key from the change and rotate it.",
      };
    }
    return { pass: true };
  },
});
