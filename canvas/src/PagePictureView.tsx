import {
  forwardRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import type { CanvasRect } from "./canvasModel.ts";
import type {
  PagePicture,
  PagePictureHeader,
  PagePictureTile,
} from "./pagePicture.ts";
import { cx } from "./parts.tsx";
import {
  isLargePicture,
  PLAN_PICTURE_LARGE_MARGIN,
  PLAN_PICTURE_MARGIN,
  pictureBand,
  pictureCovers,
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

const bandOf = (
  box: CanvasRect,
  viewport: PictureViewport,
  margin = PLAN_PICTURE_MARGIN,
) => {
  const visible = viewport.get();
  return visible ? pictureBand(box, pictureWindow(visible, margin)) : null;
};

type Spans = readonly PagePictureTile[];
const NO_SPANS: Spans = [];

/** The picture each drawn tile is of. */
const drawnTiles = new WeakMap<Element, PagePictureHeader>();

/** One tile. Its picture is let go with it: the object URL, and through `src`
 *  the decoded pixels, which WebKit otherwise keeps for a detached image. */
function PictureTile({
  lease,
  header,
  index,
  top,
  end,
  style,
  onDecoded,
  onGone,
  onFail,
}: {
  lease: PictureLease;
  header: PagePictureHeader;
  index: number;
  /** Where it is on the page, in the page's px. */
  top: number;
  end: number;
  style: CSSProperties;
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
      drawnTiles.set(image, header);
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
  }, [lease, header, index]);
  return (
    <img
      ref={ref}
      alt=""
      draggable={false}
      decoding="async"
      data-testid="plan-canvas-picture-tile"
      data-tile={index}
      data-top={top}
      data-end={end}
      className="cpc-picture-tile"
      style={style}
    />
  );
}

/** A page at one size: its file, and the tiles of it near the view. The file
 *  is read when any of the page is within half a viewport, whatever `margin`
 *  its tiles are mounted in: it is small, and they are not. */
function PictureLevel({
  store,
  viewport,
  picture,
  size,
  box,
  drawn,
  wanted,
  main,
  margin = PLAN_PICTURE_MARGIN,
  leaving = false,
  covered = NO_SPANS,
  hidden = false,
  waits = null,
  fileOnly = false,
  onSpans,
  onWhole,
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
  /** Not the size under the one to draw. It says that it is ready again when
   *  it becomes that: its tiles may all be here already. */
  main: boolean;
  /** How far past the view its tiles are mounted, in viewports. */
  margin?: number;
  /** It is on screen only until another size is, and mounts no more tiles: a
   *  zoom out brings many into view at once. */
  leaving?: boolean;
  /** What a sharper size over it hides: its tiles there are let go. */
  covered?: Spans;
  /** Its tiles decode, but are not seen. */
  hidden?: boolean;
  /** It is not ready before the size under it is, or not while it has no tile
   *  to draw. */
  waits?: "always" | "empty" | null;
  /** Its file is read, and none of its tiles is mounted. */
  fileOnly?: boolean;
  /** Whether every tile it is to draw now has decoded, at each change. */
  onWhole?: (whole: boolean) => void;
  /** The tiles of it that are on screen, whenever they change. */
  onSpans?: (spans: Spans) => void;
  onReady: (header: PagePictureHeader) => void;
  onFail: () => void;
}) {
  const [held, setHeld] = useState<{
    file: PagePicture;
    lease: PictureLease;
  } | null>(null);
  const [decoded, setDecoded] = useState<ReadonlySet<number>>(new Set());
  const [broken, setBroken] = useState(false);
  // A file that could not be read while only held is read again once its
  // tiles are wanted.
  const [heldOnly, setHeldOnly] = useState(fileOnly);
  const [reads, setReads] = useState(0);
  if (heldOnly && !fileOnly && broken) {
    setBroken(false);
    setReads(reads + 1);
  }
  if (heldOnly !== fileOnly) setHeldOnly(fileOnly);
  const latest = useRef({
    picture,
    size,
    box,
    onSpans,
    onWhole,
    onReady,
    onFail,
  });
  latest.current = { picture, size, box, onSpans, onWhole, onReady, onFail };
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
  }, [store, viewport, reads]);

  const tiles = held?.file.header.tiles;
  const range = useSyncExternalStore(
    viewport.subscribe,
    () => {
      if (!tiles || fileOnly) return "0:0";
      const { first, end } = pictureTiles(tiles, bandOf(box, viewport, margin));
      return `${first}:${end}`;
    },
    () => "0:0",
  );
  const [first, end] = range.split(":").map(Number) as [number, number];
  const mounted = useRef<readonly number[]>([]);
  const indexes = Array.from(
    { length: end - first },
    (_, n) => first + n,
  ).filter(
    (index) =>
      (!leaving || mounted.current.includes(index)) &&
      !pictureCovers(covered, tiles![index]!),
  );
  useEffect(() => {
    mounted.current = indexes;
  });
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
  const whole = held !== null && indexes.every((index) => decoded.has(index));
  // Again when it becomes the size under another: its tiles may all be here.
  const tells = onWhole !== undefined;
  useEffect(() => {
    if (tells) latest.current.onWhole?.(whole);
  }, [whole, tells]);
  const ready =
    whole && waits !== "always" && !(waits === "empty" && end === first);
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
  }, [ready, header, main]);
  // Two frames again: what is under a tile goes once the tile is on screen,
  // and is back as soon as the tile is not.
  const spansKey = indexes.filter((index) => decoded.has(index)).join(" ");
  const said = useRef(new Set<string>());
  useEffect(() => {
    if (!latest.current.onSpans || !tiles) return;
    const drawnNow = spansKey ? spansKey.split(" ") : [];
    const say = (keys: readonly string[]) => {
      said.current = new Set(keys);
      latest.current.onSpans?.(keys.map((index) => tiles[Number(index)]!));
    };
    const stay = drawnNow.filter((index) => said.current.has(index));
    if (stay.length < said.current.size) say(stay);
    if (stay.length === drawnNow.length) return;
    let second = 0;
    const one = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => say(drawnNow));
    });
    return () => {
      cancelAnimationFrame(one);
      cancelAnimationFrame(second);
    };
  }, [spansKey, tiles]);
  useEffect(
    () => () => {
      if (said.current.size > 0) latest.current.onSpans?.(NO_SPANS);
    },
    [],
  );
  if (!held || !tiles) return null;
  return (
    <>
      {indexes.map((index) => {
        const tile = tiles[index]!;
        return (
          <PictureTile
            key={index}
            lease={held.lease}
            header={held.file.header}
            index={index}
            top={tile.top}
            end={tile.top + tile.height}
            style={{
              visibility: hidden ? "hidden" : undefined,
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

/** How long a page about to go live keeps the size under its largest one, in
 *  ms (#34790): its frame mostly paints sooner, and then no large tile, hidden
 *  at once, is decoded beside it. */
export const PLAN_PICTURE_OPEN_MS = 1_000;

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
  /** The size drawn where `size` has no tile yet (`pictureSizeUnder`). */
  under?: PlanPictureSize | null;
  /** Its page is live or about to be: `under` is drawn in place of `size`, if
   *  it can be read. Once `covered`, the file of `size` is read too, so that
   *  its tiles are soon there when the page is left. */
  spared?: boolean;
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

/** The picture a person sees in `host` at `y`, in the page's px: that of the
 *  uppermost tile there, of either size, as they are not cut at the same
 *  places. From the moment it is drawn: a tap may come before the view has
 *  said that the page is (`onHeader`, #34955). */
export function pictureDrawnAt(
  host: HTMLElement,
  y: number,
): PagePictureHeader | null {
  const tile = [...host.querySelectorAll<HTMLElement>("[data-drawn]")].findLast(
    ({ dataset, style }) =>
      style.visibility !== "hidden" &&
      y >= Number(dataset.top) &&
      y <= Number(dataset.end),
  );
  return (tile && drawnTiles.get(tile)) ?? null;
}

/**
 * A page drawn from its picture (#33478): the tiles within half a viewport of
 * the view, and nothing at all of a page farther away. It takes the pointer as
 * one box, there before its tiles are, so a tap never waits for them.
 *
 * #34790: of the largest size only the tiles on screen, or almost, are
 * mounted; the size `under` it draws the rest of that half viewport, and each
 * of its tiles goes once larger ones hide it.
 */
export const PagePictureView = forwardRef<HTMLDivElement, PagePictureViewProps>(
  function PagePictureView(
    {
      store,
      viewport,
      picture,
      size: full,
      under: smaller = null,
      spared = false,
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
      under: PlanPictureSize | null;
      header: PagePictureHeader;
    } | null>(null);
    const [spans, setSpans] = useState<Spans>(NO_SPANS);
    const [underBroken, setUnderBroken] = useState<string | null>(null);
    const [underWhole, setUnderWhole] = useState(false);
    // A smaller size that cannot be read stands in for none: the large one
    // then fills the margin, for a page about to go live too.
    const usable =
      smaller && underBroken !== levelKey(picture, smaller) ? smaller : null;
    const sparing = spared && usable !== null;
    const size = sparing ? usable : full;
    const stand = sparing ? null : usable;
    // Another version of the page, its other color scheme included, is never
    // shown while this one loads.
    if (shown && (!near || !samePicturedPage(shown, { picture, size })))
      setShown(null);
    const wanted = levelKey(picture, size);
    const current = shown ? levelKey(shown.picture, shown.size) : null;
    const standing = stand && levelKey(picture, stand);
    // Drawn in this order, the sharpest last but for one on its way out.
    const levels = new Map<
      string,
      { picture: PlanPagePicture; size: PlanPictureSize }
    >();
    const add = (picture: PlanPagePicture, size: PlanPictureSize) =>
      levels.set(levelKey(picture, size), { picture, size });
    if (near) {
      if (shown && current !== wanted) {
        if (shown.under) add(shown.picture, shown.under);
        add(shown.picture, shown.size);
      }
      if (stand) add(picture, stand);
      add(picture, size);
      if (sparing && covered) add(picture, full);
    }
    const kept = sparing ? levelKey(picture, full) : null;
    const calls = useRef({ onReady, onFail, onHeader });
    calls.current = { onReady, onFail, onHeader };
    const drawnNow = shown !== null;
    // Nothing of its own hides the page under it before its tiles do.
    const bare = overPage && !drawnNow;
    // Nor is anything blurred drawn over it: the smaller size decodes unseen.
    const unseen = bare && stand !== null;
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
        {[...levels].map(([key, level]) => {
          const large = isLargePicture(level.size);
          return (
            <PictureLevel
              key={key}
              store={store}
              viewport={viewport}
              picture={level.picture}
              size={level.size}
              box={box}
              drawn={drawn}
              wanted={key === wanted || key === standing}
              main={key === wanted}
              margin={
                large && (key === wanted ? stand : shown?.under)
                  ? PLAN_PICTURE_LARGE_MARGIN
                  : undefined
              }
              leaving={large && key !== wanted}
              covered={!large && key !== wanted ? spans : undefined}
              hidden={unseen && key === standing}
              fileOnly={key === kept && key !== current}
              // The large one has no tile off screen, so what is there now
              // stays until the size under it has them all (#34790). With
              // nothing there, its own tiles are what the person sees and
              // taps, however late that size is.
              waits={
                key !== wanted ||
                current === wanted ||
                stand === null ||
                underWhole
                  ? null
                  : shown || overPage
                    ? "always"
                    : "empty"
              }
              onSpans={large ? setSpans : undefined}
              onWhole={key === standing ? setUnderWhole : undefined}
              onReady={(header) => {
                // The size under the wanted one is shown until that is.
                if (
                  key === wanted ||
                  (key === standing && current !== wanted && !unseen)
                )
                  setShown({
                    picture: level.picture,
                    size: level.size,
                    under: key === wanted ? stand : null,
                    header,
                  });
              }}
              onFail={() => {
                if (key === wanted && !sparing) calls.current.onFail?.();
                else setUnderBroken(key);
              }}
            />
          );
        })}
      </div>
    );
  },
);
