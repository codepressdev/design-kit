/**
 * Replica of `@react-native-segmented-control/segmented-control`
 * (UISegmentedControl on iOS): a capsule track with the selected segment on
 * a raised thumb. Takes `values`, `selectedIndex`, `enabled`, `tintColor`
 * (the thumb), `backgroundColor`, `fontStyle`, `activeFontStyle`,
 * `appearance` and `style`. On Android the library draws the same control
 * in JavaScript, so there is no Android variant.
 */
import React from "react";

import {
  colorOr,
  cssBox,
  flatStyle,
  iosColors,
  textStyle,
  useDark,
} from "../../_shared/native";

type FontStyle = {
  color?: string;
  fontSize?: number;
  fontWeight?: string;
  fontFamily?: string;
};

export type SegmentedControlProps = {
  values?: Array<string | { uri?: string }>;
  selectedIndex?: number;
  enabled?: boolean;
  tintColor?: string;
  backgroundColor?: string;
  fontStyle?: FontStyle;
  activeFontStyle?: FontStyle;
  appearance?: "dark" | "light";
  style?: unknown;
  testID?: string;
};

export default function SegmentedControl(props: SegmentedControlProps) {
  const systemDark = useDark();
  const dark = props.appearance ? props.appearance === "dark" : systemDark;
  const c = iosColors(dark);
  const values = props.values ?? [];
  const selected = props.selectedIndex ?? -1;
  const height = flatStyle(props.style).height ?? 32;
  const inset = 2;
  const segment = values.length ? 100 / values.length : 100;
  const enabled = props.enabled !== false;
  const thumb = colorOr(props.tintColor, dark ? "#5a5a5f" : "#ffffff");
  return (
    <div
      data-testid={props.testID}
      role="tablist"
      style={{
        position: "relative",
        display: "flex",
        boxSizing: "border-box",
        height,
        borderRadius: height / 2,
        background: colorOr(props.backgroundColor, c.fill),
        opacity: enabled ? 1 : 0.4,
        ...cssBox(props.style),
      }}
    >
      {selected >= 0 && selected < values.length ? (
        <div
          style={{
            position: "absolute",
            top: inset,
            bottom: inset,
            left: `calc(${segment * selected}% + ${inset}px)`,
            width: `calc(${segment}% - ${inset * 2}px)`,
            borderRadius: (height - inset * 2) / 2,
            background: thumb,
            boxShadow: dark ? "none" : "0 2px 6px rgba(0, 0, 0, 0.08)",
          }}
        />
      ) : null}
      {values.map((value, n) => {
        const active = n === selected;
        const font = {
          ...props.fontStyle,
          ...(active ? props.activeFontStyle : null),
        };
        return (
          <div
            key={n}
            role="tab"
            aria-selected={active}
            style={{
              position: "relative",
              flex: "1 1 0%",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              overflow: "hidden",
            }}
          >
            <span
              style={textStyle(
                font.fontSize ?? 13,
                font.fontWeight ?? (active ? 600 : 400),
                colorOr(font.color, c.label),
                font.fontFamily ? { fontFamily: font.fontFamily } : {},
              )}
            >
              {typeof value === "string" ? value : ""}
            </span>
          </div>
        );
      })}
    </div>
  );
}
