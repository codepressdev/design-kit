/**
 * The few Vitest matchers the canvas's model tests were written with, on
 * node:test, so those tests moved here (#29092) with their assertions as
 * they were: `describe`, `it` (with `it.each`) and `expect(...)` with
 * toBe, toBeNull, toEqual, toBeCloseTo, toBeGreaterThan, toBeLessThan,
 * toBeLessThanOrEqual, toBeGreaterThanOrEqual and `.not`.
 */
import assert from "node:assert/strict";
import { describe, it as nodeIt } from "node:test";

export { describe };

/** Vitest's `%s`, `%d`, `%i` and `%j` in an `each` title, in order. */
function title(name, args) {
  let at = 0;
  return name.replace(/%[sdij]/g, (token) => {
    const value = args[at++];
    return token === "%j" ? JSON.stringify(value) : String(value);
  });
}

export function it(name, fn) {
  return nodeIt(name, fn);
}

it.each = (rows) => (name, fn) => {
  for (const row of rows) {
    const args = Array.isArray(row) ? row : [row];
    nodeIt(title(name, args), () => fn(...args));
  }
};

/** A copy with every `undefined` property left out, as Vitest's toEqual
 *  ignores them. */
function defined(value) {
  if (Array.isArray(value)) return value.map(defined);
  if (value && typeof value === "object" && value.constructor === Object)
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, defined(item)]),
    );
  return value;
}

function matchers(actual, negated) {
  const check = (pass, message) => {
    if (pass === negated) assert.fail(`${negated ? "not " : ""}${message}`);
  };
  const show = (value) => {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  };
  return {
    toBe(expected) {
      if (negated) assert.notStrictEqual(actual, expected);
      else assert.strictEqual(actual, expected);
    },
    toBeNull() {
      if (negated) assert.notStrictEqual(actual, null);
      else assert.strictEqual(actual, null);
    },
    toEqual(expected) {
      if (negated)
        assert.notDeepStrictEqual(defined(actual), defined(expected));
      else assert.deepStrictEqual(defined(actual), defined(expected));
    },
    toBeCloseTo(expected, digits = 2) {
      check(
        Math.abs(actual - expected) < 10 ** -digits / 2,
        `expected ${actual} to be close to ${expected} (${digits} digits)`,
      );
    },
    toBeGreaterThan(expected) {
      check(actual > expected, `expected ${show(actual)} > ${show(expected)}`);
    },
    toBeGreaterThanOrEqual(expected) {
      check(
        actual >= expected,
        `expected ${show(actual)} >= ${show(expected)}`,
      );
    },
    toBeLessThan(expected) {
      check(actual < expected, `expected ${show(actual)} < ${show(expected)}`);
    },
    toBeLessThanOrEqual(expected) {
      check(
        actual <= expected,
        `expected ${show(actual)} <= ${show(expected)}`,
      );
    },
  };
}

export function expect(actual) {
  return { ...matchers(actual, false), not: matchers(actual, true) };
}
