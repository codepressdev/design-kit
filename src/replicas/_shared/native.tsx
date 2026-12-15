/**
 * What the built-in replicas share: the platform they draw (iOS unless the
 * kit or `replica check --platform android` says otherwise), light or dark
 * (the page's color scheme, as the device's appearance), the system fonts
 * and colours, and the iOS 26 "glass" control surface.
 *
 * Colours are sampled from iOS 27 simulator screenshots
 * (test/fixtures/replica-references).
 */
import React from "react";
import { StyleSheet, useColorScheme } from "react-native";

export type Platform = "ios" | "android";

/** The platform the kit draws replicas for. */
export function replicaPlatform(): Platform {
  const value = (globalThis as Record<string, unknown>).__CP_REPLICA_PLATFORM__;
  return value === "android" ? "android" : "ios";
}

/** True when the page (the device) is in dark mode. */
export function useDark(): boolean {
  return useColorScheme() === "dark";
}

export const FONT =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, "Helvetica Neue", Helvetica, Arial, sans-serif';
export const DISPLAY_FONT =
  '-apple-system, BlinkMacSystemFont, "SF Pro Display", system-ui, "Helvetica Neue", Helvetica, Arial, sans-serif';
export const ANDROID_FONT =
  'Roboto, "Google Sans", system-ui, Arial, sans-serif';

export const IOS = {
  light: {
    background: "#ffffff",
    label: "#000000",
    secondaryLabel: "rgba(60, 60, 67, 0.6)",
    tertiaryLabel: "rgba(60, 60, 67, 0.3)",
    separator: "rgba(60, 60, 67, 0.29)",
    fill: "#eeeeef",
    track: "#e6e6e6",
    blue: "#0088ff",
    green: "#34c759",
    switchOff: "#c5c5c7",
    glass: "#f9f9f9",
    glassBorder: "rgba(0, 0, 0, 0.05)",
    glassShadow: "0 2px 10px rgba(0, 0, 0, 0.06)",
    spinner: "#9c9c9f",
  },
  dark: {
    background: "#000000",
    label: "#ffffff",
    secondaryLabel: "rgba(235, 235, 245, 0.6)",
    tertiaryLabel: "rgba(235, 235, 245, 0.3)",
    separator: "rgba(84, 84, 88, 0.6)",
    fill: "#1c1c1f",
    track: "#191919",
    blue: "#0091ff",
    green: "#30d158",
    switchOff: "#464649",
    glass: "#1f1f1f",
    glassBorder: "rgba(255, 255, 255, 0.08)",
    glassShadow: "0 1px 6px rgba(0, 0, 0, 0.4)",
    spinner: "#78787d",
  },
};

export const MATERIAL = {
  light: {
    surface: "#fef7ff",
    onSurface: "#1d1b20",
    onSurfaceVariant: "#49454f",
    primary: "#6750a4",
    onPrimary: "#ffffff",
    primaryContainer: "#eaddff",
    surfaceVariant: "#e7e0ec",
    outline: "#79747e",
    secondaryContainer: "#e8def8",
  },
  dark: {
    surface: "#141218",
    onSurface: "#e6e0e9",
    onSurfaceVariant: "#cac4d0",
    primary: "#d0bcff",
    onPrimary: "#381e72",
    primaryContainer: "#4f378b",
    surfaceVariant: "#49454f",
    outline: "#938f99",
    secondaryContainer: "#4a4458",
  },
};

export function iosColors(dark: boolean) {
  return dark ? IOS.dark : IOS.light;
}

export function materialColors(dark: boolean) {
  return dark ? MATERIAL.dark : MATERIAL.light;
}

/** A colour prop (string) or the fallback. */
export function colorOr(value: unknown, fallback: string): string {
  return typeof value === "string" && value ? value : fallback;
}

/** The caller's `style` prop as one plain object. */
export function flatStyle(style: unknown): Record<string, unknown> {
  return (StyleSheet.flatten(style as never) as Record<string, unknown>) ?? {};
}

/** Width/height/margin/position keys of a style, for the replica's outer box. */
export function boxStyle(style: unknown): Record<string, unknown> {
  const flat = flatStyle(style);
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(flat)) {
    if (
      /^(width|height|min|max|flex|align|margin|position|top|left|right|bottom|zIndex|aspectRatio|start|end)/.test(
        key,
      )
    )
      out[key] = value;
  }
  return out;
}

/** A CSS length from a React Native number or string. */
export function px(value: unknown): string | undefined {
  if (typeof value === "number") return `${value}px`;
  if (typeof value === "string") return value;
  return undefined;
}

/** Layout keys of a React Native style, as CSS for a plain element. */
export function cssBox(style: unknown): React.CSSProperties {
  const flat = flatStyle(style);
  const css: Record<string, unknown> = {};
  const map: Record<string, string> = {
    width: "width",
    height: "height",
    minWidth: "minWidth",
    minHeight: "minHeight",
    maxWidth: "maxWidth",
    maxHeight: "maxHeight",
    margin: "margin",
    marginTop: "marginTop",
    marginBottom: "marginBottom",
    marginLeft: "marginLeft",
    marginRight: "marginRight",
    marginHorizontal: "marginInline",
    marginVertical: "marginBlock",
    position: "position",
    top: "top",
    left: "left",
    right: "right",
    bottom: "bottom",
    flex: "flex",
    flexGrow: "flexGrow",
    flexShrink: "flexShrink",
    alignSelf: "alignSelf",
    borderRadius: "borderRadius",
    zIndex: "zIndex",
    opacity: "opacity",
  };
  for (const [key, cssKey] of Object.entries(map)) {
    const value = flat[key];
    if (value == null) continue;
    css[cssKey] =
      typeof value === "number" &&
      key !== "flex" &&
      key !== "flexGrow" &&
      key !== "flexShrink" &&
      key !== "zIndex" &&
      key !== "opacity"
        ? `${value}px`
        : value;
  }
  if (typeof flat.flex === "number" && flat.flex > 0)
    css.flex = `${flat.flex} 1 0%`;
  return css as React.CSSProperties;
}

/** The iOS 26 glass surface of a bar button or a control's thumb. */
export function glassStyle(dark: boolean): React.CSSProperties {
  const c = iosColors(dark);
  return {
    background: c.glass,
    border: `0.5px solid ${c.glassBorder}`,
    boxShadow: c.glassShadow,
  };
}

/** Text that never wraps, in the system font. */
export function textStyle(
  size: number,
  weight: number | string,
  color: string,
  extra: React.CSSProperties = {},
): React.CSSProperties {
  return {
    fontFamily: size >= 20 ? DISPLAY_FONT : FONT,
    fontSize: `${size}px`,
    fontWeight: weight as React.CSSProperties["fontWeight"],
    color,
    whiteSpace: "nowrap",
    lineHeight: 1.2,
    letterSpacing: size >= 20 ? "0.2px" : "-0.2px",
    ...extra,
  };
}

/** An SVG chevron (back button and calendar arrows). */
export function Chevron({
  direction = "left",
  color,
  size = 22,
  weight = 2.6,
}: {
  direction?: "left" | "right" | "down" | "up";
  color: string;
  size?: number;
  weight?: number;
}) {
  const rotate = { left: 0, right: 180, up: 90, down: 270 }[direction];
  return (
    <svg
      width={size * 0.6}
      height={size}
      viewBox="0 0 12 20"
      style={{ transform: `rotate(${rotate}deg)`, display: "block" }}
      aria-hidden
    >
      <path
        d="M10 2 L2 10 L10 18"
        fill="none"
        stroke={color}
        strokeWidth={weight}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
