/**
 * The JSX runtime (`dist/canvas/runtime/jsx.js`): runs a Claude-style React
 * artifact inside its page's sandboxed frame, offline. It carries React,
 * react-dom, lucide-react, recharts and Tailwind's browser build, compiles
 * the page's source (`#cpc-page-source`) with sucrase and mounts its
 * default-exported component in `#root`. In an exported canvas the page
 * comes compiled (`canvas build` compiles it in Node), so the runtime runs
 * it without eval.
 *
 * Only a JSX or TSX page loads it (the canvas server serves it, or an
 * exported canvas inlines it once), so other pages and the viewer never do.
 * What it cannot run becomes a card naming why: an import it does not
 * bundle, a syntax error with its line, an error thrown while rendering.
 */
import "@tailwindcss/browser";

import * as LucideReact from "lucide-react";
import * as React from "react";
import * as ReactDOM from "react-dom";
import * as ReactDOMClient from "react-dom/client";
import * as JsxRuntime from "react/jsx-runtime";
import * as Recharts from "recharts";

import { excerpt, readSource, showCard } from "./card.ts";
import {
  asModule,
  BUNDLED_PACKAGES,
  compileArtifact,
  evaluateArtifact,
  pickComponent,
  runArtifact,
} from "./compile.mjs";

const MODULES: Record<string, unknown> = {
  react: asModule(React),
  "react/jsx-runtime": asModule(JsxRuntime),
  "react/jsx-dev-runtime": asModule(JsxRuntime),
  "react-dom": asModule(ReactDOM),
  "react-dom/client": asModule(ReactDOMClient),
  "lucide-react": asModule(LucideReact),
  recharts: asModule(Recharts),
};

const BUNDLED_LINE = `The canvas bundles ${BUNDLED_PACKAGES.join(", ")} and Tailwind classes.`;

function renderErrorCard(into: HTMLElement, error: unknown) {
  const message =
    error instanceof Error ? error.message : String(error ?? "unknown error");
  showCard(into, {
    kind: "render-error",
    title: "This component threw an error",
    lines: ["Fix the file and save it: the page reloads."],
    code: [{ text: message, mark: true }],
  });
}

class Boundary extends React.Component<
  { children: React.ReactNode },
  { error: unknown }
> {
  override state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  override render() {
    if (this.state.error) return <ErrorCard error={this.state.error} />;
    return this.props.children;
  }
}

function ErrorCard({ error }: { error: unknown }) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (ref.current) renderErrorCard(ref.current, error);
  }, [error]);
  return <div ref={ref} />;
}

declare global {
  interface Window {
    /** An exported JSX page's compiled code, put in the page by the canvas. */
    __designKitArtifact?: Parameters<typeof runArtifact>[0];
  }
}

/** The exported page's code as a function, or what kept it from loading. */
function exportedArtifact(loadError: string | undefined) {
  if (loadError) throw new Error(loadError);
  const run = window.__designKitArtifact;
  if (typeof run !== "function")
    throw new Error("The page's compiled code did not load.");
  return run;
}

function start() {
  const root = document.getElementById("root") ?? document.body;
  const page = readSource();
  if (!page) {
    showCard(root, {
      kind: "syntax-error",
      title: "This page has no source to run",
    });
    return;
  }
  const typescript = /\.tsx?$/i.test(page.file);
  // An exported canvas compiled the page already, and put its code in the
  // page as a function: no eval, so it runs where a policy forbids it (an
  // MCP Apps host). Live, the page is compiled here.
  const compiled =
    page.compiled ?? compileArtifact(page.source, { typescript });
  if (!compiled.ok) {
    const { message, line, column } = compiled.error;
    showCard(root, {
      kind: "syntax-error",
      title: line
        ? `Syntax error on line ${line}${column ? `, column ${column}` : ""}`
        : "Syntax error",
      lines: [
        `${page.file}: ${message}`,
        "Fix the file and save it: the page reloads.",
      ],
      code: line ? excerpt(page.source, line) : undefined,
    });
    return;
  }
  if (compiled.unsupported.length) {
    const names = compiled.unsupported;
    showCard(root, {
      kind: "unsupported-import",
      title:
        names.length === 1
          ? `Unsupported import: ${names[0]}`
          : `Unsupported imports: ${names.join(", ")}`,
      lines: [
        `${page.file} imports ${names.length === 1 ? "a package" : "packages"} the canvas does not bundle, so it cannot run offline.`,
        BUNDLED_LINE,
      ],
      code: names.map((name) => ({ text: `import … from "${name}"` })),
    });
    return;
  }
  let Component: React.ElementType | null;
  try {
    Component = pickComponent(
      "code" in compiled
        ? evaluateArtifact(compiled.code, MODULES)
        : runArtifact(exportedArtifact(compiled.loadError), MODULES),
    ) as React.ElementType | null;
  } catch (error) {
    renderErrorCard(root, error);
    return;
  }
  if (!Component) {
    showCard(root, {
      kind: "no-component",
      title: "No component to show",
      lines: [
        `${page.file} has no default export. Export the component to show: export default function App() { … }`,
      ],
    });
    return;
  }
  ReactDOMClient.createRoot(root).render(
    <Boundary>
      <Component />
    </Boundary>,
  );
}

if (document.readyState === "loading")
  document.addEventListener("DOMContentLoaded", start, { once: true });
else start();
