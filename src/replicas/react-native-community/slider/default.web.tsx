/**
 * Replica of `@react-native-community/slider` as iOS draws it (UISlider, iOS
 * 26: a 4-point track and a 36 x 24 glass thumb), or Material 3's slider on
 * Android. Takes `value`, `minimumValue`, `maximumValue`,
 * `minimumTrackTintColor`, `maximumTrackTintColor`, `thumbTintColor`,
 * `disabled`, `inverted` and `style`.
 */
import React from "react";

import {
  colorOr,
  cssBox,
  iosColors,
  materialColors,
  replicaPlatform,
  useDark,
} from "../../_shared/native";

export type SliderProps = {
  value?: number;
  minimumValue?: number;
  maximumValue?: number;
  minimumTrackTintColor?: string;
  maximumTrackTintColor?: string;
  thumbTintColor?: string;
  disabled?: boolean;
  inverted?: boolean;
  style?: unknown;
  testID?: string;
};

export default function Slider(props: SliderProps) {
  const dark = useDark();
  const min = props.minimumValue ?? 0;
  const max = props.maximumValue ?? 1;
  const raw = props.value ?? min;
  let fraction =
    max > min ? Math.min(1, Math.max(0, (raw - min) / (max - min))) : 0;
  if (props.inverted) fraction = 1 - fraction;
  const android = replicaPlatform() === "android";
  const thumbW = android ? 4 : 36;
  const thumbH = android ? 44 : 24;
  const track = android ? 16 : 4;
  const m = materialColors(dark);
  const c = iosColors(dark);
  const minColor = colorOr(
    props.minimumTrackTintColor,
    android ? m.primary : c.blue,
  );
  const maxColor = colorOr(
    props.maximumTrackTintColor,
    android ? m.secondaryContainer : c.track,
  );
  const left = `calc(${thumbW / 2}px + (100% - ${thumbW}px) * ${fraction})`;
  return (
    <div
      role="slider"
      aria-valuenow={raw}
      data-testid={props.testID}
      style={{
        position: "relative",
        height: 40,
        minWidth: 80,
        opacity: props.disabled ? (android ? 0.38 : 0.5) : 1,
        ...cssBox(props.style),
      }}
    >
      <div
        style={{
          position: "absolute",
          top: "50%",
          left: 0,
          width: android ? `calc(${left} - 6px)` : left,
          height: track,
          marginTop: -track / 2,
          borderRadius: android ? "8px 2px 2px 8px" : track / 2,
          background: minColor,
        }}
      />
      <div
        style={{
          position: "absolute",
          top: "50%",
          left: android ? `calc(${left} + 6px)` : left,
          right: 0,
          height: track,
          marginTop: -track / 2,
          borderRadius: android ? "2px 8px 8px 2px" : track / 2,
          background: maxColor,
        }}
      />
      <div
        style={{
          position: "absolute",
          top: "50%",
          left,
          width: thumbW,
          height: thumbH,
          marginTop: -thumbH / 2,
          marginLeft: -thumbW / 2,
          borderRadius: android ? 2 : thumbH / 2,
          background: colorOr(
            props.thumbTintColor,
            android ? m.primary : "#ffffff",
          ),
          boxShadow: android
            ? "none"
            : "0 2px 8px rgba(0, 0, 0, 0.12), 0 0 0 0.5px rgba(0, 0, 0, 0.04)",
        }}
      />
    </div>
  );
}
