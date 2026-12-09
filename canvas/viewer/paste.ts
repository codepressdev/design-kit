/**
 * + Add → Paste code: what pasted code is (an HTML page, a React component,
 * a Mermaid diagram) and the file it is saved as in the canvas's folder.
 */

export type PastedKind = "html" | "jsx" | "tsx" | "mermaid";

/** The words Mermaid starts a diagram with. */
const MERMAID_START =
  /^(graph|flowchart|sequenceDiagram|classDiagram(-v2)?|stateDiagram(-v2)?|erDiagram|journey|gantt|pie|quadrantChart|requirementDiagram|gitGraph|C4Context|C4Container|C4Component|C4Dynamic|C4Deployment|mindmap|timeline|sankey(-beta)?|xychart(-beta)?|block(-beta)?|packet(-beta)?|kanban|architecture(-beta)?|radar(-beta)?|treemap(-beta)?)\b/;

/** Without a leading front-matter block, `%%` comments and blank lines. */
function mermaidBody(text: string): string {
  return text
    .replace(/^\s*---\r?\n[\s\S]*?\r?\n---\s*\r?\n/, "")
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && !line.trim().startsWith("%%"))
    .join("\n")
    .trim();
}

/** What `text` is, or null when it is none of the kinds a page can be. */
export function pastedKind(text: string): PastedKind | null {
  const code = text.replace(/^﻿/, "").trim();
  if (!code) return null;
  if (MERMAID_START.test(mermaidBody(code))) return "mermaid";
  const module =
    /^\s*(import\s[^;]*?\bfrom\s*["']|import\s*["']|export\s+(default\b|function\b|const\b|class\b))/m.test(
      code,
    );
  const jsx = /<[A-Za-z][\w.]*(\s[^>]*)?\/?>/.test(code);
  if (module || (jsx && /\breturn\s*\(?\s*</.test(code))) {
    const types =
      /^\s*(export\s+)?(interface|type)\s+[A-Z]\w*\s*(<[^>]*>)?\s*[={]/m.test(
        code,
      ) ||
      /\buse(State|Ref|Reducer|Memo|Callback)<[^>]+>\s*\(/.test(code) ||
      /\)\s*:\s*(JSX\.Element|React\.\w+)\b/.test(code) ||
      /\b[a-z]\w*\s*:\s*(string|number|boolean)(\[\])?\s*[,;)=]/.test(code) ||
      /\bas\s+(const|string|number|HTML\w*Element)\b/.test(code);
    return types ? "tsx" : "jsx";
  }
  if (/^(<!--[\s\S]*?-->\s*)*</.test(code)) return "html";
  return null;
}

const EXTENSION: Record<PastedKind, string> = {
  html: ".html",
  jsx: ".jsx",
  tsx: ".tsx",
  mermaid: ".mmd",
};

/** `words` as a file name's stem: lower case, dashes, at most 60 long. */
function slug(words: string): string {
  return words
    .replace(/([a-z\d])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
}

/** The name pasted code is saved under (the server makes it unique). */
export function pastedFileName(text: string, kind: PastedKind): string {
  let stem = "";
  if (kind === "html") {
    const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(text)?.[1];
    if (title) stem = slug(title.replace(/&[a-z#\d]+;/gi, " "));
  } else if (kind === "jsx" || kind === "tsx") {
    const name =
      /export\s+default\s+(?:async\s+)?(?:function|class)\s+([A-Za-z_$][\w$]*)/.exec(
        text,
      )?.[1] ?? /export\s+default\s+([A-Z][\w$]*)\s*;?\s*$/m.exec(text)?.[1];
    if (name && name !== "App") stem = slug(name);
  } else {
    const title = /^\s*---\r?\n[\s\S]*?^title:\s*(.+?)\s*$/m.exec(text)?.[1];
    stem = title ? slug(title.replace(/^["']|["']$/g, "")) : "diagram";
  }
  return `${stem || "pasted"}${EXTENSION[kind]}`;
}

/** The kinds' names, as Paste code says what it found. */
export const PASTED_LABEL: Record<PastedKind, string> = {
  html: "HTML page",
  jsx: "React component (JSX)",
  tsx: "React component (TSX)",
  mermaid: "Mermaid diagram",
};
