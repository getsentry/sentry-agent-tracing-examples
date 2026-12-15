import { hasText } from "../core/text.ts";
// Reads the ref updates at the head of a `git push` request, so the git proxy can refuse any
// push but the ticket's branch (PRD 13).
// Format: https://git-scm.com/docs/pack-protocol#_reference_update_request_and_packfile_transfer

const ZERO_ID = /^0+$/u;
const UPDATE =
  /^(?<previous>[0-9a-f]{40}|[0-9a-f]{64}) (?<next>[0-9a-f]{40}|[0-9a-f]{64}) (?<ref>\S+)$/u;
const decoder = new TextDecoder();

/** True when every ref the push updates is `refs/heads/<branch>`, and none is deleted. */
export const pushesOnlyBranch = (body: Uint8Array, branch: string): boolean => {
  let offset = 0;
  for (;;) {
    const header = decoder.decode(body.subarray(offset, offset + 4));
    if (!/^[0-9a-f]{4}$/u.test(header)) {
      return false;
    }
    const length = Number.parseInt(header, 16);
    if (length === 0) {
      // The flush that ends the updates. Alone, it's the empty request git probes with.
      return true;
    }
    if (length <= 4 || offset + length > body.length) {
      return false;
    }
    // The first update is followed by a NUL and the client's capabilities.
    const line =
      decoder
        .decode(body.subarray(offset + 4, offset + length))
        .split("\0")[0]
        ?.replace(/\n$/u, "") ?? "";
    const update = UPDATE.exec(line)?.groups;
    if (
      !update ||
      !hasText(update.next) ||
      ZERO_ID.test(update.next) ||
      update.ref !== `refs/heads/${branch}`
    ) {
      return false;
    }
    offset += length;
  }
};
