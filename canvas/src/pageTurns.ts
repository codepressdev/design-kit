/**
 * #36554: pages stored in parts are shown one at a time. Pages that wait for
 * the same shared file (a kit's fonts, 12 MB in a large one) are all ready
 * the moment it arrives; joined and drawn together they are one long task,
 * and the canvas stays empty until the last of them is done. Each takes a
 * turn instead: the page the person is looking at first, and the next one
 * once the browser has painted.
 *
 * Only the joining and showing takes turns. Files are fetched as before, all
 * at once. Framework-free, as `fetchQueue.ts` is: a host holds one of these
 * and says who is first through `rank`.
 */

/** The longest a turn waits for the browser to paint, in ms. A page in a
 *  hidden tab is never painted, and must not hold up the ones behind it. */
export const PAGE_TURN_MAX_MS = 1000;

export interface PageTurns {
  /**
   * Waits for `key`'s turn. True: it is its turn, so join and show the page
   * now. False: `wanted` said no when its turn came (the page was closed, or
   * asked for anew), and the turn went to the next one. Nothing is handed
   * back: the next turn starts after the browser has painted, whatever became
   * of this page, so one that fails or never ends holds up no other.
   */
  take(key: string, wanted?: () => boolean): Promise<boolean>;
  /** How many wait. */
  readonly waiting: number;
}

/**
 * Turns by the lowest `rank`, read when each turn starts, so a page that
 * comes into view while it waits goes next; among equals, the first to ask.
 */
export function createPageTurns({
  rank,
  painted = afterPagePaint,
}: {
  rank: (key: string) => number;
  /** Resolves once what the last turn showed is painted. */
  painted?: () => Promise<unknown>;
}): PageTurns {
  let queue: {
    key: string;
    wanted: () => boolean;
    resolve: (turn: boolean) => void;
  }[] = [];
  let busy = false;

  const next = () => {
    const dropped = queue.filter((each) => !each.wanted());
    queue = queue.filter((each) => !dropped.includes(each));
    for (const each of dropped) each.resolve(false);
    let best = queue[0];
    if (!best) {
      busy = false;
      return;
    }
    for (const each of queue) if (rank(each.key) < rank(best.key)) best = each;
    queue = queue.filter((each) => each !== best);
    best.resolve(true);
    let paint: Promise<unknown>;
    try {
      paint = painted();
    } catch {
      paint = Promise.resolve();
    }
    void paint.then(next, next);
  };

  return {
    take(key, wanted = () => true) {
      return new Promise((resolve) => {
        queue.push({ key, wanted, resolve });
        if (busy) return;
        busy = true;
        // Pages freed by the same file ask one after another: wait for them
        // all, so the first turn goes by rank.
        setTimeout(next, 0);
      });
    },
    get waiting() {
      return queue.length;
    },
  };
}

/**
 * Resolves after a page just handed to the canvas has been painted: the
 * canvas mounts it in one frame and draws it in the next.
 */
export function afterPagePaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== "function" || document.hidden) {
      setTimeout(resolve, 0);
      return;
    }
    const timer = setTimeout(resolve, PAGE_TURN_MAX_MS);
    const frame = (then: () => void) =>
      requestAnimationFrame(() => setTimeout(then, 0));
    frame(() =>
      frame(() => {
        clearTimeout(timer);
        resolve();
      }),
    );
  });
}
