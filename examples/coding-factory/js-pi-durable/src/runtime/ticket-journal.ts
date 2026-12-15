import { replay } from "../machines/ticket-history.ts";
import type { JournalEntry, TicketInput } from "../machines/ticket-history.ts";
import type { TicketRecord } from "../machines/ticket-machine.ts";

export const RECORD_KEY = "record";
const BASE = "journal:base";
const HEAD = "journal:head";
const key = (index: number) =>
  "journal:input:" + index.toString().padStart(12, "0");

// The first entry checkpoints the existing record, including any in-flight command.
// An old object upgrades on its first write without running a migration on a read.
export async function appendDecision(
  txn: DurableObjectTransaction,
  before: TicketRecord,
  input: TicketInput,
  after: TicketRecord
): Promise<void> {
  const index = ((await txn.get<number>(HEAD)) ?? 0) + 1;
  if (index === 1) {
    await txn.put(BASE, before);
  }
  await txn.put(key(index), { version: 1, input } satisfies JournalEntry);
  await txn.put(HEAD, index);
  await txn.put(RECORD_KEY, after);
}

// Diagnostic read only. Freeze the upper bound so a concurrent delivery cannot
// extend the replay. The raw entries never cross the Ticket object's boundary.
export async function replayHistory(
  storage: DurableObjectStorage
): Promise<TicketRecord | undefined> {
  const count = await storage.get<number>(HEAD);
  if (!count) {
    return undefined;
  }
  let record = await storage.get<TicketRecord>(BASE);
  if (!record) {
    throw new Error("Missing ticket checkpoint");
  }
  for (let start = 1; start <= count; start += 64) {
    const end = Math.min(count + 1, start + 64);
    const page = await storage.list<JournalEntry>({
      start: key(start),
      end: key(end),
    });
    if (page.size !== end - start) {
      throw new Error("Incomplete ticket history");
    }
    for (const entry of page.values()) {
      record = replay(record, entry);
    }
  }
  return record;
}
