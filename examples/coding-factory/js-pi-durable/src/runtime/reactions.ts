import type { ExtensionContext, TransitionNotice } from "../core/extensions.ts";
import type { TicketState } from "../machines/ticket-machine.ts";
import { extensionContext, factoryConfig } from "./stage.ts";
import type { FactoryWorkerEnv } from "./worker-env.ts";

type Notice = Omit<TransitionNotice, keyof ExtensionContext | "signal">;
interface Pending {
  loop: string;
  name: string;
  notice: Notice;
  attempts: number;
  due: number;
}

const prefix = "reaction:";

// The machine queues open_pr on entry into pr_open. Notify only once the forge
// confirms the draft, so a failed create cannot announce a nonexistent PR.
export const reactionState = (state: TicketState) =>
  state.kind === "pr_open" && !state.hasOpenPr ? "fixing" : state.kind;

/** Save only public identifiers in the same transaction as the transition. */
export const enqueueReactions = async (
  txn: DurableObjectTransaction,
  loop: string,
  stage: string,
  transition: Omit<Notice, "id">,
  sequence: number,
  idle: boolean
) => {
  const writes: Promise<void>[] = [];
  for (const reaction of factoryConfig.loops[loop]?.reactions ?? []) {
    if (reaction.to !== transition.to) {
      continue;
    }
    const id = `${stage}:${transition.ticketKey}:${sequence}:${reaction.name}`;
    writes.push(
      txn.put(prefix + id, {
        loop,
        name: reaction.name,
        notice: { ...transition, id },
        attempts: 0,
        due: Date.now(),
      } satisfies Pending)
    );
  }
  await Promise.all(writes);
  if (idle && writes.length) {
    await txn.setAlarm(Date.now());
  }
};

// Allow a killed Worker to redeliver by id. A failed notification never changes the
// command retry count, the ticket's budget or the release observation deadline.
export const dispatchReactions = async (
  ctx: DurableObjectState,
  env: FactoryWorkerEnv,
  idle: boolean
) => {
  const now = Date.now();
  const batch = await ctx.storage.transaction(async (txn) => {
    const ready: Pending[] = [];
    const pending = await txn.list<Pending>({ prefix });
    let next = Infinity;
    const writes: Promise<void>[] = [];
    for (const [key, item] of pending) {
      if (item.due <= now) {
        item.attempts += 1;
        item.due = now + 10_000 * 2 ** (item.attempts - 1);
        writes.push(txn.put(key, item));
        ready.push(item);
      }
      next = Math.min(next, item.due);
    }
    await Promise.all(writes);
    // Busy tickets already have a command alarm. Never speed up retries to send a notification.
    if (idle && next < ((await txn.getAlarm()) ?? Infinity)) {
      await txn.setAlarm(next);
    }
    return ready;
  });
  for (const item of batch) {
    ctx.waitUntil(deliver(ctx.storage, env, item));
  }
};

const deliver = async (
  storage: DurableObjectStorage,
  env: FactoryWorkerEnv,
  item: Pending
) => {
  const reaction = factoryConfig.loops[item.loop]?.reactions?.find(
    (r) => r.name === item.name && r.to === item.notice.to
  );
  try {
    if (reaction) {
      await reaction.run({
        ...item.notice,
        ...extensionContext(env),
        signal: AbortSignal.timeout(8000),
      });
    }
  } catch {
    // A thrown HTTP error can contain headers or a response body. Log identifiers only.
    console.warn("Factory reaction failed", {
      id: item.notice.id,
      attempt: item.attempts,
    });
    if (item.attempts < 3) {
      return;
    }
  }
  await storage.delete(prefix + item.notice.id);
};
