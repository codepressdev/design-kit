/**
 * A small Markdown renderer for Markdown pages on the canvas: headings,
 * paragraphs, lists, block quotes, fenced and indented code, rules, tables
 * left as text, and inline code, emphasis, links and images. Raw HTML is
 * shown as text. Enough to read a note or a plan; not CommonMark.
 */

export function escapeHtml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** A link's target, kept only for http(s), mailto, anchors and relative
 *  paths; anything else (`javascript:`) becomes `#`. */
function safeHref(href) {
  const trimmed = href.trim();
  const scheme = /^([a-z][\w+.-]*):/i.exec(trimmed);
  if (!scheme) return trimmed;
  return /^(https?|mailto)$/i.test(scheme[1]) ? trimmed : "#";
}

function inline(text) {
  const codes = [];
  let out = text.replace(/`([^`]+)`/g, (_, code) => {
    codes.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = escapeHtml(out);
  out = out.replace(
    /!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g,
    (_, alt, src) =>
      `<img alt="${alt}" src="${escapeHtml(safeHref(decode(src)))}">`,
  );
  out = out.replace(
    /\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g,
    (_, label, href) =>
      `<a href="${escapeHtml(safeHref(decode(href)))}" target="_blank" rel="noopener noreferrer">${label}</a>`,
  );
  out = out
    .replace(
      /\*\*([^*]+)\*\*|__([^_]+)__/g,
      (_, a, b) => `<strong>${a ?? b}</strong>`,
    )
    .replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    .replace(/(^|[^_\w])_([^_\s][^_]*)_(?!\w)/g, "$1<em>$2</em>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>");
  return out.replace(/\u0000(\d+)\u0000/g, (_, index) => codes[Number(index)]);
}

const decode = (text) =>
  text
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");

export function renderMarkdown(source) {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let i = 0;
  const isBlank = (line) => line.trim() === "";
  const listItem = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i += 1;
      continue;
    }
    const fence = /^\s*(`{3,}|~{3,})\s*([\w-]*)/.exec(line);
    if (fence) {
      const body = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) {
        body.push(lines[i]);
        i += 1;
      }
      i += 1;
      const lang = fence[2] ? ` class="language-${escapeHtml(fence[2])}"` : "";
      out.push(`<pre><code${lang}>${escapeHtml(body.join("\n"))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      i += 1;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push("<hr>");
      i += 1;
      continue;
    }
    if (/^ {4}|^\t/.test(line)) {
      const body = [];
      while (
        i < lines.length &&
        (/^ {4}|^\t/.test(lines[i]) || isBlank(lines[i]))
      ) {
        body.push(lines[i].replace(/^ {4}|^\t/, ""));
        i += 1;
      }
      out.push(
        `<pre><code>${escapeHtml(body.join("\n").trimEnd())}</code></pre>`,
      );
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) {
        body.push(lines[i].replace(/^\s*>\s?/, ""));
        i += 1;
      }
      out.push(`<blockquote>${renderMarkdown(body.join("\n"))}</blockquote>`);
      continue;
    }
    if (listItem.test(line)) {
      const ordered = /^\s*\d/.test(line);
      const items = [];
      while (i < lines.length && listItem.test(lines[i])) {
        const [, , , text] = listItem.exec(lines[i]);
        const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
        items.push(
          task
            ? `<li><input type="checkbox" disabled${task[1] === " " ? "" : " checked"}> ${inline(task[2])}</li>`
            : `<li>${inline(text)}</li>`,
        );
        i += 1;
        // A continuation line belongs to the item.
        while (
          i < lines.length &&
          /^\s{2,}\S/.test(lines[i]) &&
          !listItem.test(lines[i])
        ) {
          items[items.length - 1] = items[items.length - 1].replace(
            /<\/li>$/,
            ` ${inline(lines[i].trim())}</li>`,
          );
          i += 1;
        }
      }
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.join("")}</${tag}>`);
      continue;
    }
    const paragraph = [];
    while (
      i < lines.length &&
      !isBlank(lines[i]) &&
      !/^(#{1,6})\s|^\s*(`{3,}|~{3,})|^\s*>/.test(lines[i]) &&
      !listItem.test(lines[i])
    ) {
      paragraph.push(lines[i].trim());
      i += 1;
    }
    out.push(`<p>${inline(paragraph.join(" "))}</p>`);
  }
  return out.join("\n");
}
