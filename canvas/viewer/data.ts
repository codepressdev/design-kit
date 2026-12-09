/**
 * The viewer's data: the canvas's state (live over server-sent events, or
 * the export's), each page's document, and the writes the server takes.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import {
  EMPTY_STATE,
  type ShareStatus,
  type ViewerConfig,
  type ViewerPage,
  type ViewerState,
} from "./model.ts";
import { withRuntimes } from "./runtimes.ts";

export type Connection = "connecting" | "live" | "lost" | "static";

/** The canvas's state: the export's, or the server's as it changes. */
export function useViewerState(config: ViewerConfig): {
  state: ViewerState;
  connection: Connection;
  loaded: boolean;
  share: ShareStatus;
} {
  const [state, setState] = useState<ViewerState>(config.state ?? EMPTY_STATE);
  const [share, setShare] = useState<ShareStatus>({ phase: "idle" });
  const [loaded, setLoaded] = useState(config.mode === "static");
  const [connection, setConnection] = useState<Connection>(
    config.mode === "static" ? "static" : "connecting",
  );
  useEffect(() => {
    if (config.mode !== "live") return;
    const source = new EventSource("/_canvas/events");
    source.addEventListener("state", (event) => {
      try {
        setState(
          JSON.parse((event as MessageEvent<string>).data) as ViewerState,
        );
        setLoaded(true);
        setConnection("live");
      } catch {
        // A malformed event: the next one says the whole state again.
      }
    });
    // Sharing's progress: signing in, uploading, the link.
    source.addEventListener("share", (event) => {
      try {
        setShare(
          JSON.parse((event as MessageEvent<string>).data) as ShareStatus,
        );
      } catch {
        // The next event says it again.
      }
    });
    // EventSource reconnects by itself (the server asks for 1 s).
    source.addEventListener("error", () => setConnection("lost"));
    return () => source.close();
  }, [config.mode]);
  return { state, connection, loaded, share };
}

export type DocLoad =
  | { status: "loading" }
  | { status: "ready"; html: string; version: number }
  | { status: "error"; version: number };

/**
 * Each page's document, by key. Live, a page's document is read again when
 * its version goes up; until the new one has arrived the old one stays on
 * the canvas, so an edit never flashes the page empty.
 */
export function usePageDocs(
  config: ViewerConfig,
  pages: readonly ViewerPage[],
): {
  docs: Record<string, DocLoad>;
  retry: (page: ViewerPage) => void;
} {
  const [docs, setDocs] = useState<Record<string, DocLoad>>(() => {
    if (config.mode !== "static") return {};
    const out: Record<string, DocLoad> = {};
    for (const [key, html] of Object.entries(config.docs ?? {}))
      out[key] = {
        status: "ready",
        html: withRuntimes(html, config.runtimes),
        version: 1,
      };
    return out;
  });
  const asked = useRef<Record<string, number>>({});
  const tokens = useRef<Record<string, number>>({});

  const load = useCallback((page: ViewerPage) => {
    const { key, version } = page;
    asked.current[key] = version;
    const token = (tokens.current[key] = (tokens.current[key] ?? 0) + 1);
    const settle = (next: DocLoad) => {
      if (tokens.current[key] === token)
        setDocs((held) => ({ ...held, [key]: next }));
    };
    setDocs((held) =>
      held[key]?.status === "ready"
        ? held
        : { ...held, [key]: { status: "loading" } },
    );
    void fetch(`/_canvas/doc?key=${encodeURIComponent(key)}&v=${version}`, {
      cache: "no-store",
    })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        settle({ status: "ready", html: await response.text(), version });
      })
      .catch(() => settle({ status: "error", version }));
  }, []);

  useEffect(() => {
    if (config.mode !== "live") return;
    for (const page of pages) {
      if (page.kind === "link") continue;
      if (asked.current[page.key] === page.version) continue;
      load(page);
    }
  }, [config.mode, pages, load]);

  const retry = useCallback(
    (page: ViewerPage) => {
      if (config.mode !== "live") return;
      setDocs((held) => ({ ...held, [page.key]: { status: "loading" } }));
      load(page);
    },
    [config.mode, load],
  );
  return { docs, retry };
}

async function post(
  config: ViewerConfig,
  path: string,
  body: BodyInit,
  type: string,
): Promise<Response> {
  return fetch(path, {
    method: "POST",
    headers: {
      "Content-Type": type,
      "X-Canvas-Token": config.writeToken ?? "",
    },
    body,
  });
}

async function errorOf(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string };
    return body.error ?? `The canvas said ${response.status}.`;
  } catch {
    return `The canvas said ${response.status}.`;
  }
}

/** What became of a move: written to canvas.json; kept by the server
 *  because canvas.json cannot be read now (`unreadable`, written once it
 *  can) or is of a newer version (`unsupported`, kept until it stops); or
 *  not taken at all. */
export type MoveOutcome = "saved" | "unreadable" | "unsupported" | "failed";

/** Saves a page's move (and the pages it carried) to canvas.json. */
export async function savePageMove(
  config: ViewerConfig,
  key: string,
  move: {
    placement: { x: number; y: number };
    carried: { id: string; placement: { x: number; y: number } }[];
  },
): Promise<MoveOutcome> {
  try {
    const response = await post(
      config,
      "/_canvas/move",
      JSON.stringify({
        key,
        placement: move.placement,
        carried: move.carried.map((each) => ({
          id: each.id,
          placement: each.placement,
        })),
      }),
      "application/json",
    );
    if (!response.ok) return "failed";
    const body = (await response.json()) as {
      saved?: boolean;
      heldFor?: string;
    };
    if (body.saved) return "saved";
    return body.heldFor === "unsupported" ? "unsupported" : "unreadable";
  } catch {
    return "failed";
  }
}

/** Adds a dropped or chosen file to the watched folder. */
export async function addFile(
  config: ViewerConfig,
  file: File,
): Promise<{ name?: string; error?: string }> {
  try {
    const response = await post(
      config,
      `/_canvas/upload?name=${encodeURIComponent(file.name)}`,
      file,
      "application/octet-stream",
    );
    if (!response.ok) return { error: await errorOf(response) };
    return (await response.json()) as { name: string };
  } catch {
    return { error: "The canvas server is not answering." };
  }
}

/** Adds a link page (a `.url` file) to the watched folder. */
export async function addLink(
  config: ViewerConfig,
  url: string,
): Promise<{ name?: string; error?: string }> {
  try {
    const response = await post(
      config,
      "/_canvas/link",
      JSON.stringify({ url }),
      "application/json",
    );
    if (!response.ok) return { error: await errorOf(response) };
    return (await response.json()) as { name: string };
  } catch {
    return { error: "The canvas server is not answering." };
  }
}
