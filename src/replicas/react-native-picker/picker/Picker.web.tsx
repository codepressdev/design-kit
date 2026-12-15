/**
 * Replica of `@react-native-picker/picker`'s `Picker` as iOS draws it
 * (UIPickerView: a wheel of rows on a cylinder, the selected row on a grey
 * capsule), or on Android the closed dropdown field (`mode="dropdown"`) or
 * dialog field the screen shows until it is tapped. Takes `selectedValue`,
 * `enabled`, `itemStyle` (`color`, `fontSize`), `mode`, `dropdownIconColor`,
 * `style` and `Picker.Item` children (`label`, `value`, `color`, `enabled`).
 */
import React from "react";

import {
  colorOr,
  cssBox,
  flatStyle,
  iosColors,
  materialColors,
  replicaPlatform,
  textStyle,
  useDark,
} from "../../_shared/native";

export type PickerItemProps = {
  label?: string;
  value?: unknown;
  color?: string;
  enabled?: boolean;
};

export function PickerItem(_props: PickerItemProps): null {
  return null;
}

export type PickerProps = {
  selectedValue?: unknown;
  enabled?: boolean;
  itemStyle?: unknown;
  mode?: "dialog" | "dropdown";
  dropdownIconColor?: string;
  style?: unknown;
  testID?: string;
  children?: React.ReactNode;
};

/** Row pitch and wheel radius of UIPickerView, in points. */
const ROW = 32;
const RADIUS = 100;
const HIGHLIGHT = 34;

function itemsOf(children: React.ReactNode): PickerItemProps[] {
  const items: PickerItemProps[] = [];
  React.Children.forEach(children, (child) => {
    if (React.isValidElement(child)) items.push(child.props as PickerItemProps);
  });
  return items;
}

export function Picker(props: PickerProps) {
  const dark = useDark();
  const items = itemsOf(props.children);
  const found = items.findIndex((item) => item.value === props.selectedValue);
  const selected = found >= 0 ? found : 0;
  if (replicaPlatform() === "android") {
    const m = materialColors(dark);
    const label = items[selected]?.label ?? "";
    return (
      <div
        data-testid={props.testID}
        role="combobox"
        style={{
          display: "flex",
          alignItems: "center",
          height: 56,
          padding: "0 12px 0 16px",
          boxSizing: "border-box",
          opacity: props.enabled === false ? 0.38 : 1,
          ...cssBox(props.style),
        }}
      >
        <span
          style={textStyle(
            16,
            400,
            flatStyle(props.style).color ?? m.onSurface,
            { flex: 1, fontFamily: "Roboto, system-ui, sans-serif" },
          )}
        >
          {label}
        </span>
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden>
          <path
            d="M7 10l5 5 5-5z"
            fill={colorOr(props.dropdownIconColor, m.onSurfaceVariant)}
          />
        </svg>
      </div>
    );
  }
  const c = iosColors(dark);
  const item = flatStyle(props.itemStyle);
  const size = typeof item.fontSize === "number" ? item.fontSize : 22;
  const box = cssBox(props.style);
  return (
    <div
      data-testid={props.testID}
      role="listbox"
      style={{
        position: "relative",
        height: 216,
        overflow: "hidden",
        opacity: props.enabled === false ? 0.5 : 1,
        ...box,
      }}
    >
      <div
        style={{
          position: "absolute",
          top: "50%",
          left: 9,
          right: 9,
          height: HIGHLIGHT,
          marginTop: -HIGHLIGHT / 2,
          borderRadius: HIGHLIGHT / 2,
          background: dark ? "#151517" : "#f4f4f5",
        }}
      />
      {items.map((entry, n) => {
        const angle = ((n - selected) * ROW) / RADIUS;
        if (Math.abs(angle) >= Math.PI / 2) return null;
        const offset = RADIUS * Math.sin(angle);
        const squash = Math.cos(angle);
        const active = n === selected;
        const color = colorOr(entry.color ?? item.color, c.label);
        return (
          <div
            key={n}
            role="option"
            aria-selected={active}
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              top: "50%",
              height: ROW,
              marginTop: -ROW / 2,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              transform: `translateY(${offset}px) scaleY(${squash})`,
              opacity: active ? 1 : Math.max(0, 0.36 * squash),
            }}
          >
            <span
              style={textStyle(size, 400, color, { letterSpacing: "0.3px" })}
            >
              {entry.label ?? String(entry.value ?? "")}
            </span>
          </div>
        );
      })}
    </div>
  );
}

Picker.Item = PickerItem;

export default Picker;
