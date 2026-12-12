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

export interface PlanFetchQueue {
  /**
   * Queues `key`'s fetch, in place of a fetch of it still queued, started
   * in a microtask once the free slots are filled by rank. `run`
   * holds its slot until the promise it returns settles, so a fetch that
   * re-reads a URL and tries again counts once. `urgent` (a file saved, Try
   * again) is taken before every page that is not.
   */
  add(
    key: string,
    run: () => Promise<unknown>,
    options?: { urgent?: boolean },
  ): void;
  /** Drops every queued fetch; one in flight runs on, holding its slot. */
  clear(): void;
  /** How many fetches are in flight, and how many wait. */
  readonly active: number;
  readonly queued: number;
}

interface Job {
  run: () => Promise<unknown>;
  urgent: boolean;
  /** When it was queued: among equals, the earlier is taken first. */
  seq: number;
}

/**
 * A queue that runs at most `concurrency` fetches at once, taking next the
 * urgent ones (earliest first), then the one with the lowest `rank` (read
 * when a slot frees, so the order follows the view), then the earliest.
 */
export function createPlanFetchQueue({
  rank,
  concurrency = PLAN_FETCH_CONCURRENCY,
}: {
  rank: (key: string) => number;
  concurrency?: number;
}): PlanFetchQueue {
  const waiting = new Map<string, Job>();
  let active = 0;
  let seq = 0;
  let scheduled = false;

  const next = (): string | null => {
    let best: string | null = null;
    let bestJob: Job | null = null;
    let bestRank = Infinity;
    for (const [key, job] of waiting) {
      const value = job.urgent ? -Infinity : rank(key);
      const better =
        bestJob === null ||
        value < bestRank ||
        (value === bestRank && job.seq < bestJob.seq);
      if (better) {
        best = key;
        bestJob = job;
        bestRank = value;
      }
    }
    return best;
  };

  const pump = () => {
    while (active < Math.max(1, concurrency) && waiting.size) {
      const key = next();
      if (key === null) return;
      const job = waiting.get(key)!;
      waiting.delete(key);
      active += 1;
      let ran: Promise<unknown>;
      try {
        ran = Promise.resolve(job.run());
      } catch (error) {
        ran = Promise.reject(error);
      }
      void ran
        .catch(() => undefined)
        .then(() => {
          active -= 1;
          pump();
        });
    }
  };

  return {
    add(key, run, options) {
      const held = waiting.get(key);
      seq += 1;
      waiting.set(key, {
        run,
        // A page asked for urgently stays urgent when asked for again.
        urgent: options?.urgent === true || held?.urgent === true,
        seq: held?.seq ?? seq,
      });
      // After the caller's other adds (a whole canvas asked for at once), so
      // the first slots go by rank, not by which page was added first.
      if (scheduled) return;
      scheduled = true;
      queueMicrotask(() => {
        scheduled = false;
        pump();
      });
    },
    clear() {
      waiting.clear();
    },
    get active() {
      return active;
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
