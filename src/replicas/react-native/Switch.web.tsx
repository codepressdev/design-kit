/**
 * Replica of React Native's `Switch` as iOS draws it (UISwitch, iOS 26: a
 * 64 x 28 capsule with a 38 x 24 thumb), or Material 3's switch on Android.
 * react-native-web draws its own switch, so this one is opt-in: the kit uses
 * it when the config's `components.reactNativeReplicas` lists `Switch`.
 * Takes `value`, `disabled`, `trackColor`, `thumbColor`,
 * `ios_backgroundColor` and `style`.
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

export type SwitchProps = {
  value?: boolean;
  disabled?: boolean;
  trackColor?: { false?: string | null; true?: string | null };
  thumbColor?: string;
  ios_backgroundColor?: string;
  style?: unknown;
  testID?: string;
};

export default function Switch(props: SwitchProps) {
  const dark = useDark();
  const on = Boolean(props.value);
  const box = cssBox(props.style);
  if (replicaPlatform() === "android") {
    const m = materialColors(dark);
    const thumb = on ? 24 : 16;
    return (
      <div
        role="switch"
        aria-checked={on}
        data-testid={props.testID}
        style={{
          position: "relative",
          boxSizing: "border-box",
          width: 52,
          height: 32,
          borderRadius: 16,
          background: on
            ? colorOr(props.trackColor?.true, m.primary)
            : colorOr(props.trackColor?.false, m.surfaceVariant),
          border: on ? "none" : `2px solid ${m.outline}`,
          opacity: props.disabled ? 0.38 : 1,
          ...box,
        }}
      >
        <div
          style={{
            position: "absolute",
            top: "50%",
            left: on ? 52 - 4 - thumb : 6,
            width: thumb,
            height: thumb,
            marginTop: -thumb / 2 - (on ? 0 : 0),
            borderRadius: "50%",
            background: colorOr(props.thumbColor, on ? m.onPrimary : m.outline),
          }}
        />
      </div>
    );
  }
  const c = iosColors(dark);
  const track = on
    ? colorOr(props.trackColor?.true, c.green)
    : colorOr(
        props.trackColor?.false ?? props.ios_backgroundColor,
        c.switchOff,
      );
  return (
    <div
      role="switch"
      aria-checked={on}
      data-testid={props.testID}
      style={{
        position: "relative",
        width: 64,
        height: 28,
        borderRadius: 14,
        background: track,
        opacity: props.disabled ? 0.5 : 1,
        ...box,
      }}
    >
      <div
        style={{
          position: "absolute",
          top: 2,
          left: on ? 64 - 2 - 38 : 2,
          width: 38,
          height: 24,
          borderRadius: 12,
          background: colorOr(props.thumbColor, "#ffffff"),
          boxShadow:
            "0 1px 3px rgba(0, 0, 0, 0.12), 0 0 0 0.5px rgba(0, 0, 0, 0.04)",
        }}
      />
    </div>
  );
}
