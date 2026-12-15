import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { pushesOnlyBranch } from "./git-receive-pack.ts";

const BRANCH = "factory-preview/pr-1/APP-1";
const id = fc.stringMatching(/^[1-9a-f]{40}$/u);

/** A push request as git sends it: the ref updates, a flush, then the pack. */
const push = (refs: readonly string[], newId: string): Uint8Array => {
  const lines = refs.map(
    (ref, index) =>
      `${"0".repeat(40)} ${newId} ${ref}${index === 0 ? "\0 report-status agent=git/2" : ""}`
  );
  const packets = lines.map(
    (line) => (line.length + 4).toString(16).padStart(4, "0") + line
  );
  return new TextEncoder().encode(`${packets.join("")}0000PACK...`);
};

describe("pushesOnlyBranch", () => {
  it("allows a push exactly when every ref it updates is the ticket's branch", () => {
    const ref = fc.constantFrom(
      `refs/heads/${BRANCH}`,
      "refs/heads/main",
      `refs/heads/${BRANCH}/x`,
      "refs/tags/v1"
    );
    fc.assert(
      fc.property(
        fc.array(ref, { minLength: 1, maxLength: 4 }),
        id,
        (refs, newId) => {
          expect(pushesOnlyBranch(push(refs, newId), BRANCH)).toBe(
            refs.every((name) => name === `refs/heads/${BRANCH}`)
          );
        }
      )
    );
  });

  it("refuses to delete the branch", () => {
    expect(
      pushesOnlyBranch(push([`refs/heads/${BRANCH}`], "0".repeat(40)), BRANCH)
    ).toBe(false);
  });
});
