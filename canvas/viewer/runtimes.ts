/**
 * An exported canvas holds each page runtime (JSX, Mermaid) once, in its
 * config; a JSX or Mermaid page's document has an empty
 * `<script data-cpc-runtime="…">` where its runtime goes. This puts the
 * runtime's code there, so the page's sandboxed frame runs it offline. Live,
 * the tag has a `src` on the canvas server and is left as it is.
 */
const PLACEHOLDER = /<script data-cpc-runtime="([a-z]+)"><\/script>/;

export function withRuntimes(
  html: string,
  runtimes: Record<string, string> | undefined,
): string {
  if (!runtimes) return html;
  return html.replace(PLACEHOLDER, (whole, name: string) => {
    const code = runtimes[name];
    if (code === undefined) return whole;
    // A function replacement: `$` in the code is never a pattern.
    return `<script data-cpc-runtime="${name}">${code.replace(/<\/script/gi, "<\\/script")}</script>`;
  });
}
