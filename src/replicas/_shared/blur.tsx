/**
 * The blur both BlurView replicas draw: CSS `backdrop-filter` with the
 * radius, saturation and tint of the UIKit blur style (UIBlurEffect.Style),
 * scaled by strength (expo-blur's `intensity`, 0 to 100, which iOS applies
 * as the fraction of the effect). Android draws no live blur by default
 * (expo-blur without `experimentalBlurMethod`): a translucent tint only.
 *
 * Values are fitted to iOS 27 simulator screenshots of UIVisualEffectView.
 */
import React from "react";

import { cssBox, replicaPlatform, useDark } from "./native";

type Look = {
  radius: number;
  saturate: number;
  tint: [number, number, number, number];
};

/** Per style: its look in light and in dark mode. */
export const BLUR_STYLES: Record<string, { light: Look; dark: Look }> = {
  regular: {
    light: { radius: 30, saturate: 1.8, tint: [255, 255, 255, 0.3] },
    dark: { radius: 22, saturate: 1.4, tint: [28, 28, 30, 0.8] },
  },
  light: {
    light: { radius: 30, saturate: 1.8, tint: [255, 255, 255, 0.3] },
    dark: { radius: 30, saturate: 1.8, tint: [255, 255, 255, 0.3] },
  },
  extraLight: {
    light: { radius: 22, saturate: 1.4, tint: [255, 255, 255, 0.65] },
    dark: { radius: 22, saturate: 1.4, tint: [255, 255, 255, 0.65] },
  },
  dark: {
    light: { radius: 22, saturate: 1.4, tint: [28, 28, 30, 0.8] },
    dark: { radius: 22, saturate: 1.4, tint: [28, 28, 30, 0.8] },
  },
  prominent: {
    light: { radius: 30, saturate: 1.8, tint: [255, 255, 255, 0.55] },
    dark: { radius: 22, saturate: 1.4, tint: [28, 28, 30, 0.75] },
  },
  systemUltraThinMaterial: {
    light: { radius: 26, saturate: 1.8, tint: [255, 255, 255, 0.15] },
    dark: { radius: 20, saturate: 1.4, tint: [28, 28, 30, 0.3] },
  },
  systemThinMaterial: {
    light: { radius: 30, saturate: 1.8, tint: [255, 255, 255, 0.3] },
    dark: { radius: 22, saturate: 1.4, tint: [28, 28, 30, 0.45] },
  },
  systemMaterial: {
    light: { radius: 30, saturate: 1.8, tint: [255, 255, 255, 0.45] },
    dark: { radius: 22, saturate: 1.4, tint: [28, 28, 30, 0.6] },
  },
  systemThickMaterial: {
    light: { radius: 30, saturate: 1.8, tint: [255, 255, 255, 0.62] },
    dark: { radius: 22, saturate: 1.4, tint: [28, 28, 30, 0.75] },
  },
  systemChromeMaterial: {
    light: { radius: 30, saturate: 1.8, tint: [246, 246, 246, 0.6] },
    dark: { radius: 22, saturate: 1.4, tint: [38, 38, 40, 0.7] },
  },
};

/** The UIKit style for a style name (`systemMaterialDark`, `chromeMaterialLight`…). */
export function blurStyle(name: string | undefined, dark: boolean): Look {
  let key = name ?? "regular";
  let mode: "light" | "dark" = dark ? "dark" : "light";
  const forced = /^(.*?)(Light|Dark)$/.exec(key);
  if (forced && forced[1] && key !== "extraLight") {
    key = forced[1];
    mode = forced[2] === "Dark" ? "dark" : "light";
  }
  if (key === "default") key = "regular";
  if (key === "xlight") key = "extraLight";
  if (!key.startsWith("system") && /Material$/.test(key))
    key = `system${key[0].toUpperCase()}${key.slice(1)}`;
  return (BLUR_STYLES[key] ?? BLUR_STYLES.regular)[mode];
}

export function Blur({
  style,
  look,
  strength = 1,
  overlayColor,
  testID,
  children,
}: {
  style?: unknown;
  look: Look;
  strength?: number;
  overlayColor?: string;
  testID?: string;
  children?: React.ReactNode;
}) {
  const android = replicaPlatform() === "android";
  const f = Math.max(0, Math.min(1, strength));
  const [r, g, b, a] = look.tint;
  const tint =
    overlayColor ??
    `rgba(${r}, ${g}, ${b}, ${android ? Math.max(a, 0.6) * f : a * f})`;
  const filter = android
    ? "none"
    : `blur(${(look.radius * f).toFixed(2)}px) saturate(${(1 + (look.saturate - 1) * f).toFixed(3)})`;
  return (
    <div
      data-testid={testID}
      style={{
        position: "relative",
        overflow: "hidden",
        backdropFilter: filter,
        WebkitBackdropFilter: filter,
        background: tint,
        ...cssBox(style),
      }}
    >
      {children}
    </div>
  );
}

export function useBlurDark() {
  return useDark();
}
