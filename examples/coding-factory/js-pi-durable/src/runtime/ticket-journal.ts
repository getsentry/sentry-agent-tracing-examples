import { replay } from "../machines/ticket-history.ts";
import type { JournalEntry, TicketInput } from "../machines/ticket-history.ts";
import type { TicketRecord } from "../machines/ticket-machine.ts";

export const RECORD_KEY = "record";
const BASE = "journal:base";
const HEAD = "journal:head";
const key = (index: number) =>
  `journal:input:${index.toString().padStart(12, "0")}`;

// The first entry checkpoints the existing record, including any in-flight command.
// An old object upgrades on its first write without running a migration on a read.
export const appendDecision = async (
  txn: DurableObjectTransaction,
  before: TicketRecord,
  input: TicketInput,
  after: TicketRecord
): Promise<void> => {
  const index = ((await txn.get<number>(HEAD)) ?? 0) + 1;
  if (index === 1) {
    await txn.put(BASE, before);
  }
  await txn.put(key(index), { version: 1, input } satisfies JournalEntry);
  await txn.put(HEAD, index);
  await txn.put(RECORD_KEY, after);
};

// Diagnostic read only. Freeze the upper bound so a concurrent delivery cannot
// extend the replay. The raw entries never cross the Ticket object's boundary.
export const replayHistory = async (
  storage: DurableObjectStorage
): Promise<TicketRecord | undefined> => {
  const count = await storage.get<number>(HEAD);
  if (count === undefined || count === 0) {
    return undefined;
  }
  const record = await storage.get<TicketRecord>(BASE);
  if (!record) {
    throw new Error("Missing ticket checkpoint");
  }
  const replayPage = async (
    start: number,
    current: TicketRecord
  ): Promise<TicketRecord> => {
    const end = Math.min(count + 1, start + 64);
    const page = await storage.list<JournalEntry>({
      start: key(start),
      end: key(end),
    });
    if (page.size !== end - start) {
      throw new Error("Incomplete ticket history");
    }
    let restored = current;
    for (const entry of page.values()) {
      restored = replay(restored, entry);
    }
    return end > count ? restored : await replayPage(end, restored);
  };
  return await replayPage(1, record);
};
