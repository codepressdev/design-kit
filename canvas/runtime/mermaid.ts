/**
 * The Mermaid runtime (`dist/canvas/runtime/mermaid.js`): draws a `.mmd`
 * page's diagram inside its sandboxed frame, offline, with the Mermaid the
 * package bundles. Only a Mermaid page loads it. A diagram Mermaid cannot
 * read becomes a card with its error and the line it names.
 */
import mermaid from "mermaid";

import { excerpt, readSource, showCard } from "./card.ts";

/** The line a Mermaid error names ("Parse error on line 3"), or null. */
function errorLine(message: string): number | null {
  const match = /\bline:?\s*(\d+)/i.exec(message);
  return match ? Number(match[1]) : null;
}

async function start() {
  const root = document.getElementById("root") ?? document.body;
  const page = readSource();
  if (!page) return;
  // A leading front-matter block or blank lines are Mermaid's to read.
  const source = page.source;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: "default",
  });
  try {
    await mermaid.parse(source);
    const { svg } = await mermaid.render("cpc-diagram", source);
    root.innerHTML = svg;
    root.dataset.cpcRendered = "mermaid";
  } catch (error) {
    // A failed render can leave its scratch element behind.
    document.getElementById("dcpc-diagram")?.remove();
    const message =
      error instanceof Error ? error.message : String(error ?? "unknown error");
    const line = errorLine(message);
    root.style.padding = "0";
    showCard(root, {
      kind: "syntax-error",
      title: line
        ? `Mermaid can't read line ${line}`
        : "Mermaid can't read this diagram",
      lines: [
        `${page.file}: ${(message.split("\n")[0] ?? "").replace(/:\s*$/, "")}`,
        // Mermaid's own "Expecting …" line says what it wanted.
        ...message
          .split("\n")
          .filter((text) => /^Expecting\b/.test(text))
          .slice(0, 1),
        "Fix the file and save it: the page reloads.",
      ],
      code: line
        ? excerpt(source, line)
        : message
            .split("\n")
            .slice(1)
            .filter(Boolean)
            .map((text) => ({ text })),
    });
  }
}

if (document.readyState === "loading")
  document.addEventListener("DOMContentLoaded", () => void start(), {
    once: true,
  });
else void start();
