/**
 * #30018: the order a canvas reads its pages' HTML in, a few at a time. A
 * canvas of 50 pages fetches at most `PLAN_FETCH_CONCURRENCY` documents at
 * once, the page the person is looking at (or was linked to) first, and the
 * order is read again each time a fetch ends: a jump to the 45th page makes
 * it the next one read, not one queued behind pages 7 to 44.
 *
 * Framework-free: the hosts (the design-kit viewer, CodePress's shared
 * canvas) hold one queue each and say who is first through `rank`.
 */

/** How many page documents a canvas fetches at once. */
export const PLAN_FETCH_CONCURRENCY = 6;

/**
 * #33879: how many more a canvas fetches at once for the page the person
 * jumped to or is editing (`priority`), when every one of the
 * `PLAN_FETCH_CONCURRENCY` slots is taken by pages read ahead: that page
 * starts now, not once one of them ends.
 */
export const PLAN_FETCH_PRIORITY_CONCURRENCY = 1;

export interface PlanFetchQueue {
  /**
   * Queues `key`'s fetch, in place of a fetch of it still queued, started
   * in a microtask once the free slots are filled by rank. `run`
   * holds its slot until the promise it returns settles, so a fetch that
   * re-reads a URL and tries again counts once. `urgent` (a file saved, Try
   * again) is taken before every page that is not. `priority` (the page
   * the person jumped to, or is editing) is taken next, and when every
   * slot is taken it starts at once in the priority slot (#33879).
   * `identity` names what the fetch reads (the page's content): while a
   * fetch of `key` with the same identity is in flight, this one waits for
   * it, so the same read never runs twice at once; another identity (new
   * content) may start beside it, as before.
   */
  add(
    key: string,
    run: () => Promise<unknown>,
    options?: { urgent?: boolean; priority?: boolean; identity?: string },
  ): void;
  /**
   * #33879: makes `key`'s queued fetch a priority one (as `add`'s
   * `priority`), started at once in the priority slot when every other
   * slot is taken. A page with a fetch in flight starts no second one: it
   * stays queued, if it is, as it was. True when `key` was waiting.
   */
  prioritize(key: string): boolean;
  /**
   * #33479: `key`'s fetches in flight count no longer, and one queued behind
   * them is dropped: the caller adds its own next. For a read that never
   * ended, asked for anew; its late answer is the caller's to drop.
   */
  giveUp(key: string): void;
  /** Drops every queued fetch; one in flight runs on, holding its slot. */
  clear(): void;
  /** How many fetches are in flight (the priority slot's too), and how
   *  many wait. */
  readonly active: number;
  readonly queued: number;
}

interface Job {
  run: () => Promise<unknown>;
  urgent: boolean;
  /** The page the person jumped to or edits (#33879). */
  priority: boolean;
  /** What it reads, for `add`'s `identity` (#33879). */
  identity: string | undefined;
  /** When it was queued: among equals, the earlier is taken first. */
  seq: number;
}

/**
 * A queue that runs at most `concurrency` fetches at once, taking next the
 * urgent ones (earliest first), then the priority ones, then the others,
 * each by the lowest `rank` (read when a slot frees, so the order follows
 * the view), then the earliest. With every one of those slots taken, a
 * priority fetch of a page not in flight takes one of `priorityConcurrency`
 * slots of its own at once (#33879).
 */
export function createPlanFetchQueue({
  rank,
  concurrency = PLAN_FETCH_CONCURRENCY,
  priorityConcurrency = PLAN_FETCH_PRIORITY_CONCURRENCY,
}: {
  rank: (key: string) => number;
  concurrency?: number;
  priorityConcurrency?: number;
}): PlanFetchQueue {
  const waiting = new Map<string, Job>();
  // How many fetches of each page are in flight: a priority fetch never
  // starts a second one of a page (#33879).
  const running = new Map<string, number>();
  // And of each page's identity: the same read never runs twice at once.
  const runningAs = new Map<string, number>();
  const identityKey = (key: string, identity: string) =>
    `${key}\u0000${identity}`;
  const flights = new Set<{ key: string; end: () => void }>();
  let active = 0;
  let burst = 0;
  let seq = 0;
  let scheduled = false;

  const next = (priorityOnly: boolean): string | null => {
    let best: string | null = null;
    let bestJob: Job | null = null;
    let bestClass = Infinity;
    let bestRank = Infinity;
    for (const [key, job] of waiting) {
      // #33879: the same read in flight (one asked for again after its
      // view let it go and came back) is waited for, never run twice.
      if (
        job.identity !== undefined &&
        runningAs.has(identityKey(key, job.identity))
      )
        continue;
      // The priority slot never reads a page that has a fetch in flight.
      if (priorityOnly && (!job.priority || running.has(key))) continue;
      const of = job.urgent ? 0 : job.priority ? 1 : 2;
      // Of several priority pages the one that leads the view goes first.
      const value = job.urgent ? 0 : rank(key);
      const better =
        bestJob === null ||
        of < bestClass ||
        (of === bestClass &&
          (value < bestRank || (value === bestRank && job.seq < bestJob.seq)));
      if (better) {
        best = key;
        bestJob = job;
        bestClass = of;
        bestRank = value;
      }
    }
    return best;
  };

  const launch = (key: string, inBurst: boolean) => {
    const job = waiting.get(key)!;
    waiting.delete(key);
    if (inBurst) burst += 1;
    else active += 1;
    running.set(key, (running.get(key) ?? 0) + 1);
    const as =
      job.identity === undefined ? null : identityKey(key, job.identity);
    if (as !== null) runningAs.set(as, (runningAs.get(as) ?? 0) + 1);
    let ran: Promise<unknown>;
    try {
      ran = Promise.resolve(job.run());
    } catch (error) {
      ran = Promise.reject(error);
    }
    const flight = {
      key,
      end: () => {
        // Given up before it ended.
        if (!flights.delete(flight)) return;
        if (inBurst) burst -= 1;
        else active -= 1;
        const left = (running.get(key) ?? 1) - 1;
        if (left > 0) running.set(key, left);
        else running.delete(key);
        if (as !== null) {
          const same = (runningAs.get(as) ?? 1) - 1;
          if (same > 0) runningAs.set(as, same);
          else runningAs.delete(as);
        }
      },
    };
    flights.add(flight);
    void ran
      .catch(() => undefined)
      .then(() => {
        flight.end();
        pump();
      });
  };

  const pump = () => {
    while (active < Math.max(1, concurrency) && waiting.size) {
      const key = next(false);
      if (key === null) break;
      launch(key, false);
    }
    // Every slot taken: the page the person asked for does not wait.
    while (burst < Math.max(0, priorityConcurrency) && waiting.size) {
      const key = next(true);
      if (key === null) break;
      launch(key, true);
    }
  };

  const schedule = () => {
    // After the caller's other adds (a whole canvas asked for at once), so
    // the first slots go by rank, not by which page was added first.
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      pump();
    });
  };

  return {
    add(key, run, options) {
      const held = waiting.get(key);
      seq += 1;
      waiting.set(key, {
        run,
        // A page asked for urgently stays urgent when asked for again.
        urgent: options?.urgent === true || held?.urgent === true,
        priority: options?.priority === true || held?.priority === true,
        identity: options?.identity,
        seq: held?.seq ?? seq,
      });
      schedule();
    },
    prioritize(key) {
      const held = waiting.get(key);
      if (!held) return false;
      if (!held.priority) {
        held.priority = true;
        schedule();
      }
      return true;
    },
    giveUp(key) {
      waiting.delete(key);
      for (const flight of [...flights]) if (flight.key === key) flight.end();
      schedule();
    },
    clear() {
      waiting.clear();
    },
    get active() {
      return active + burst;
    },
    get queued() {
      return waiting.size;
    },
  };
}

/**
 * Each page's rank for `createPlanFetchQueue`: the `first` keys in their
 * order (a `?node=` link, the page shown, the page in view; nulls and keys
 * not in `order` skipped), then the pages nearest the first of them in
 * `order` (the canvas's position order), the next one before the one
 * above, so the pages around the view come before the far ones; with no
 * `first`, position order. Lower is sooner.
 */
export function planFetchRanks(
  order: readonly string[],
  first: readonly (string | null | undefined)[] = [],
): Map<string, number> {
  const ranks = new Map<string, number>();
  const index = new Map(order.map((key, at) => [key, at]));
  const leads = first.filter(
    (key): key is string => typeof key === "string" && index.has(key),
  );
  for (const key of leads) if (!ranks.has(key)) ranks.set(key, ranks.size);
  const base = ranks.size;
  const anchor = leads.length ? index.get(leads[0]!)! : 0;
  order.forEach((key, at) => {
    if (ranks.has(key)) return;
    const distance = Math.abs(at - anchor);
    ranks.set(key, base + distance * 2 + (at < anchor ? 1 : 0));
  });
  return ranks;
}
