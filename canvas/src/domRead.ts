/**
 * Reads and changes a page's elements through the browser's own getters and
 * methods. A `<form>` answers for its fields by name on the element itself
 * (`<input name="children">` is `form.children`), in front of what every
 * element has; its prototype, which markup does not reach, has the browser's
 * own. The canvas draws pages written elsewhere, so what walks their
 * elements asks the prototype.
 */

/** `node[name]`, as the browser defines it. */
export function readOwn<N extends Node, K extends keyof N>(
  node: N,
  name: K,
): N[K] {
  return Reflect.get(Object.getPrototypeOf(node) as object, name, node) as N[K];
}

type Method<N, K extends keyof N> = Extract<
  N[K],
  (...args: never[]) => unknown
>;

/** `node[name](...args)`, with the browser's own method. */
export function callOwn<N extends Node, K extends keyof N>(
  node: N,
  name: K,
  ...args: Parameters<Method<N, K>>
): ReturnType<Method<N, K>> {
  return Reflect.apply(
    readOwn(node, name) as (...args: unknown[]) => unknown,
    node,
    args,
  ) as ReturnType<Method<N, K>>;
}

/** The nearest element from `element` up that matches, or null. */
export function closestOwn(element: Element, selector: string): Element | null {
  return callOwn(element, "closest", selector) as Element | null;
}

/** An element's lower-cased name and its attributes now, or null when they
 *  can't be read. */
export function readElement(
  element: Element,
): { name: string; attributes: Attr[] } | null {
  try {
    const name: unknown = readOwn(element, "localName");
    const attributes = Array.from(readOwn(element, "attributes"));
    return typeof name === "string"
      ? { name: name.toLowerCase(), attributes }
      : null;
  } catch {
    return null;
  }
}
