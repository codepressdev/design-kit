/**
 * Replica of React Native's `ActivityIndicator` as iOS draws it
 * (UIActivityIndicatorView: eight fading spokes, 20 points small and 37
 * large), or Material's circular indicator on Android, drawn still. It is
 * opt-in, as react-native-web draws its own: the kit uses it when the
 * config's `components.reactNativeReplicas` lists `ActivityIndicator`.
 * Takes `size` ("small", "large" or a number), `color`, `animating`,
 * `hidesWhenStopped` and `style`.
 */
import React from "react";

import {
  colorOr,
  cssBox,
  iosColors,
  materialColors,
  replicaPlatform,
  useDark,
} from "../_shared/native";

export type ActivityIndicatorProps = {
  size?: "small" | "large" | number;
  color?: string;
  animating?: boolean;
  hidesWhenStopped?: boolean;
  style?: unknown;
  testID?: string;
};

/** Spoke opacities from the leading spoke round (iOS 26). */
const LARGE_INNER = 0.165;
const LARGE_LENGTH = 0.3;
const LARGE_WIDTH = 0.13;
const SPOKES = [1, 0.83, 0.66, 0.49, 0.32, 0.32, 0.32, 0.32];

export default function ActivityIndicator(props: ActivityIndicatorProps) {
  const dark = useDark();
  const android = replicaPlatform() === "android";
  const size =
    typeof props.size === "number"
      ? props.size
      : props.size === "large"
        ? android
          ? 48
          : 37
        : android
          ? 24
          : 20;
  const hidden = props.animating === false && props.hidesWhenStopped !== false;
  const box: React.CSSProperties = {
    width: size,
    height: size,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    ...cssBox(props.style),
  };
  if (hidden) return <div data-testid={props.testID} style={box} />;
  if (android) {
    const color = colorOr(props.color, materialColors(dark).primary);
    const stroke = size / 10;
    const r = size / 2 - stroke;
    const around = 2 * Math.PI * r;
    return (
      <div data-testid={props.testID} role="progressbar" style={box}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={r}
            fill="none"
            stroke={color}
            strokeWidth={stroke}
            strokeLinecap="round"
            strokeDasharray={`${around * 0.7} ${around}`}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        </svg>
      </div>
    );
  }
  const color = colorOr(props.color, iosColors(dark).spinner);
  // UIKit's large spinner has shorter, thinner spokes for its size.
  const large = size >= 30;
  const length = size * (large ? LARGE_LENGTH : 0.29);
  const width = size * (large ? LARGE_WIDTH : 0.15);
  const inner = size * (large ? LARGE_INNER : 0.2);
  return (
    <div data-testid={props.testID} role="progressbar" style={box}>
      <svg
        width={size}
        height={size}
        viewBox={`${-size / 2} ${-size / 2} ${size} ${size}`}
      >
        {SPOKES.map((opacity, n) => (
          <rect
            key={n}
            x={-width / 2}
            y={inner}
            width={width}
            height={length}
            rx={width / 2}
            fill={color}
            opacity={opacity}
            transform={`rotate(${90 - n * 45})`}
          />
        ))}
      </svg>
    </div>
  );
}
