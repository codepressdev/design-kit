import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import type { CanvasRect } from "./canvasModel.ts";
import type { PagePicture, PagePictureHeader } from "./pagePicture.ts";
import { cx } from "./parts.tsx";
import {
  pictureBand,
  pictureDistance,
  pictureTiles,
  pictureWindow,
  samePicturedPage,
  type PlanPagePicture,
  type PlanPictureSize,
} from "./pictureModel.ts";
import type { PictureLease, PictureStore } from "./pictureStore.ts";

/** #33478: what the canvas shows now, in content px. Pages read it for
 *  themselves, so a scroll draws only the pages whose tiles change, never the
 *  whole canvas. */
export interface PictureViewport {
  get(): CanvasRect | null;
  set(visible: CanvasRect | null): void;
  subscribe(onChange: () => void): () => void;
}

export function createPictureViewport(): PictureViewport {
  let visible: CanvasRect | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => visible,
    set(next) {
      if (
        visible === next ||
        (visible &&
          next &&
          visible.x === next.x &&
          visible.y === next.y &&
          visible.width === next.width &&
          visible.height === next.height)
      )
        return;
      visible = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(onChange) {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
  };
}

const bandOf = (box: CanvasRect, viewport: PictureViewport) => {
  const visible = viewport.get();
  return visible ? pictureBand(box, pictureWindow(visible)) : null;
};

/** One tile. Its picture is let go with it: the object URL, and through `src`
 *  the decoded pixels, which WebKit otherwise keeps for a detached image. */
function PictureTile({
  lease,
  index,
  style,
  onDecoded,
  onGone,
  onFail,
}: {
  lease: PictureLease;
  index: number;
  style: { top: number; width: number; height: number };
  onDecoded: (index: number) => void;
  /** It left the window: it has to decode again when it comes back. */
  onGone: (index: number) => void;
  onFail: () => void;
}) {
  const ref = useRef<HTMLImageElement>(null);
  const calls = useRef({ onDecoded, onGone, onFail });
  calls.current = { onDecoded, onGone, onFail };
  useLayoutEffect(() => {
    const image = ref.current;
    if (!image) return;
    let drawn = true;
    const done = () => {
      if (!drawn) return;
      image.dataset.drawn = "";
      calls.current.onDecoded(index);
    };
    const failed = () => {
      if (drawn) calls.current.onFail();
    };
    image.src = lease.tile(index);
    if (typeof image.decode === "function")
      image.decode().then(done, () => {
        // An engine short of memory can refuse to decode ahead of the paint
        // an image it draws all the same.
        if (image.complete && image.naturalWidth > 0) done();
        else failed();
      });
    else {
      image.onload = done;
      image.onerror = failed;
    }
    return () => {
      drawn = false;
      image.onload = null;
      image.onerror = null;
      image.removeAttribute("src");
      lease.releaseTile(index);
      calls.current.onGone(index);
    };
  }, [lease, index]);
  return (
    <img
      ref={ref}
      alt=""
      draggable={false}
      decoding="async"
      data-testid="plan-canvas-picture-tile"
      data-tile={index}
      className="cpc-picture-tile"
      style={style}
    />
  );
}

/** A page at one size: its file, and the tiles of it near the view. */
function PictureLevel({
  store,
  viewport,
  picture,
  size,
  box,
  drawn,
  wanted,
  onReady,
  onFail,
}: {
  store: PictureStore;
  viewport: PictureViewport;
  picture: PlanPagePicture;
  size: PlanPictureSize;
  box: CanvasRect;
  drawn: number;
  /** The size to draw now. The other is only on screen until this one is: a
   *  failure of it matters if it is wanted again. */
  wanted: boolean;
  onReady: (header: PagePictureHeader) => void;
  onFail: () => void;
}) {
  const [held, setHeld] = useState<{
    file: PagePicture;
    lease: PictureLease;
  } | null>(null);
  const [decoded, setDecoded] = useState<ReadonlySet<number>>(new Set());
  const [broken, setBroken] = useState(false);
  const latest = useRef({ picture, size, box, onReady, onFail });
  latest.current = { picture, size, box, onReady, onFail };
  useEffect(() => {
    if (broken && wanted) latest.current.onFail();
  }, [broken, wanted]);
  useEffect(() => {
    let live = true;
    const lease = store.lease({
      picture: latest.current.picture,
      size: latest.current.size,
      rank: () => {
        const visible = viewport.get();
        return visible
          ? pictureDistance(latest.current.box, visible)
          : Number.POSITIVE_INFINITY;
      },
      // After the lease is ours: the store may already hold the file.
      onFile: (file) =>
        queueMicrotask(() => {
          if (!live) return;
          setHeld({ file, lease });
        }),
      onFail: () => {
        if (live) setBroken(true);
      },
    });
    return () => {
      live = false;
      lease.release();
      setHeld(null);
      setDecoded(new Set());
      setBroken(false);
    };
  }, [store, viewport]);

  const tiles = held?.file.header.tiles;
  const range = useSyncExternalStore(
    viewport.subscribe,
    () => {
      if (!tiles) return "0:0";
      const { first, end } = pictureTiles(tiles, bandOf(box, viewport));
      return `${first}:${end}`;
    },
    () => "0:0",
  );
  const [first, end] = range.split(":").map(Number) as [number, number];
  const indexes = Array.from({ length: end - first }, (_, n) => first + n);
  const onDecoded = useCallback(
    (index: number) => setDecoded((was) => new Set(was).add(index)),
    [],
  );
  const onGone = useCallback(
    (index: number) =>
      setDecoded((was) => {
        if (!was.has(index)) return was;
        const next = new Set(was);
        next.delete(index);
        return next;
      }),
    [],
  );
  const failed = useCallback(() => setBroken(true), []);
  const ready = held !== null && indexes.every((index) => decoded.has(index));
  const header = held?.file.header;
  useEffect(() => {
    if (!ready || !header) return;
    // Two frames: the tiles are on screen before what they replace goes.
    let second = 0;
    const one = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => latest.current.onReady(header));
    });
    return () => {
      cancelAnimationFrame(one);
      cancelAnimationFrame(second);
    };
  }, [ready, header]);
  if (!held || !tiles) return null;
  return (
    <>
      {indexes.map((index) => {
        const tile = tiles[index]!;
        return (
          <PictureTile
            key={index}
            lease={held.lease}
            index={index}
            style={{
              top: tile.top * drawn,
              width: held.file.header.width * drawn,
              height: tile.height * drawn,
            }}
            onDecoded={onDecoded}
            onGone={onGone}
            onFail={failed}
          />
        );
      })}
    </>
  );
}

const levelKey = (picture: PlanPagePicture, size: PlanPictureSize) =>
  `${picture.contentSha}:${size.scale}:${size.scheme}:${size.width}x${size.height}`;

/** How long a page near the view may be bare paper before it says that it is
 *  being drawn, in ms: longer than a picture already here takes, so panning
 *  shows no flicker of it. */
export const PLAN_PICTURE_QUIET_MS = 400;

function Late({ children }: { children: ReactNode }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLate(true), PLAN_PICTURE_QUIET_MS);
    return () => clearTimeout(timer);
  }, []);
  return late ? children : null;
}

export interface PagePictureViewProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "children"
> {
  store: PictureStore;
  viewport: PictureViewport;
  picture: PlanPagePicture;
  /** The size to draw (`pictureSizeFor`). A new one is drawn once its tiles
   *  have decoded; until then the last one stays. */
  size: PlanPictureSize;
  /** The page's box, in content px. */
  box: CanvasRect;
  /** Layout px for each CSS px of the page: the canvas's zoom where pages are
   *  laid out at their size on screen, 1 inside a scaled layer. */
  drawn: number;
  /** The page's live frame is shown over all of it. The tiles stay, so the
   *  page is there in the same frame the live one goes. */
  covered?: boolean;
  /** The paper under a page that paints no background of its own. */
  paper?: string;
  /** Its page may be dark and the canvas knows no paper for it: it stands on
   *  the placeholder's. */
  undrawn?: boolean;
  /** The page is drawn under it another way, and shows until its tiles do. */
  overPage?: boolean;
  /** What a page near the view shows while its first tiles are long in
   *  coming. */
  waiting?: ReactNode;
  /** Whether everything of the page near the view is on screen: false again
   *  once the page is far from the view and holds nothing. */
  onReady?: (ready: boolean) => void;
  /** A file or a tile of it could not be drawn: the page needs its HTML. */
  onFail?: () => void;
  /** Where the controls and text fields of what is on screen are; null while
   *  nothing is. */
  onHeader?: (header: PagePictureHeader | null) => void;
}

/** Whether a person sees the picture in `host` at `y`, in the page's px. */
export function pictureDrawnAt(
  host: HTMLElement,
  header: PagePictureHeader,
  y: number,
): boolean {
  const tile = header.tiles.findIndex(
    ({ top, height }) => y >= top && y <= top + height,
  );
  return host.querySelector(`[data-tile="${tile}"][data-drawn]`) !== null;
}

/**
 * A page drawn from its picture (#33478): the tiles within half a viewport of
 * the view, and nothing at all of a page farther away. It takes the pointer as
 * one box, there before its tiles are, so a tap never waits for them.
 */
export const PagePictureView = forwardRef<HTMLDivElement, PagePictureViewProps>(
  function PagePictureView(
    {
      store,
      viewport,
      picture,
      size,
      box,
      drawn,
      covered = false,
      paper,
      undrawn = false,
      overPage = false,
      waiting,
      onReady,
      onFail,
      onHeader,
      style,
      className,
      ...rest
    },
    ref,
  ) {
    const near = useSyncExternalStore(
      viewport.subscribe,
      () => bandOf(box, viewport) !== null,
      () => false,
    );
    const [shown, setShown] = useState<{
      picture: PlanPagePicture;
      size: PlanPictureSize;
      header: PagePictureHeader;
    } | null>(null);
    // Another version of the page, its other color scheme included, is never
    // shown while this one loads.
    if (shown && (!near || !samePicturedPage(shown, { picture, size })))
      setShown(null);
    const wanted = levelKey(picture, size);
    const current = shown ? levelKey(shown.picture, shown.size) : null;
    const levels = !near
      ? []
      : shown && current !== wanted
        ? [shown, { picture, size }]
        : [{ picture, size }];
    const calls = useRef({ onReady, onFail, onHeader });
    calls.current = { onReady, onFail, onHeader };
    const drawnNow = shown !== null;
    // Nothing of its own hides the page under it before its tiles do.
    const bare = overPage && !drawnNow;
    useEffect(() => {
      calls.current.onReady?.(drawnNow);
    }, [drawnNow]);
    useEffect(() => () => calls.current.onReady?.(false), []);
    const header = shown?.header ?? null;
    useLayoutEffect(() => calls.current.onHeader?.(header), [header]);
    return (
      <div
        data-testid="plan-canvas-picture"
        data-scale={shown?.size.scale}
        aria-hidden="true"
        {...rest}
        // Far from the view it is no stop for the keyboard.
        tabIndex={near ? rest.tabIndex : undefined}
        ref={ref}
        className={cx(
          "cpc-picture",
          undrawn && !bare && "cpc-undrawn",
          className,
        )}
        style={{
          ...style,
          width: box.width * drawn,
          height: box.height * drawn,
          backgroundColor: bare ? undefined : paper,
          visibility: covered ? "hidden" : undefined,
        }}
      >
        {near && !shown && waiting ? <Late>{waiting}</Late> : null}
        {levels.map((level) => {
          const key = levelKey(level.picture, level.size);
          return (
            <PictureLevel
              key={key}
              store={store}
              viewport={viewport}
              picture={level.picture}
              size={level.size}
              box={box}
              drawn={drawn}
              wanted={key === wanted}
              onReady={(header) => {
                if (key === wanted)
                  setShown({
                    picture: level.picture,
                    size: level.size,
                    header,
                  });
              }}
              onFail={() => calls.current.onFail?.()}
            />
          );
        })}
      </div>
    );
  },
);
