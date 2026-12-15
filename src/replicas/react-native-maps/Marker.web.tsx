/**
 * Replica of `react-native-maps`' `Marker`, inside the `MapView` replica:
 * Apple Maps' red balloon with a white pin (a Google-style pin on Android or
 * with `provider="google"`), its point on `coordinate`, `title` below it.
 * Takes `coordinate`, `title`, `pinColor`, `opacity` and custom marker
 * children (drawn in place of the balloon).
 */
import React from "react";

import { colorOr, textStyle, useDark } from "../_shared/native";
import { MapContext, project } from "./MapView.web";

export type MarkerProps = {
  coordinate?: { latitude: number; longitude: number };
  title?: string;
  description?: string;
  pinColor?: string;
  opacity?: number;
  children?: React.ReactNode;
  testID?: string;
};

export function Marker(props: MarkerProps) {
  const frame = React.useContext(MapContext);
  const dark = useDark();
  if (!frame || !props.coordinate) return null;
  const { x, y } = project(
    frame,
    props.coordinate.latitude,
    props.coordinate.longitude,
  );
  const color = colorOr(props.pinColor, "#ee5a7f");
  return (
    <div
      data-testid={props.testID}
      style={{
        position: "absolute",
        left: x,
        top: y,
        width: 0,
        height: 0,
        opacity: props.opacity ?? 1,
      }}
    >
      {props.children ? (
        <div
          style={{ position: "absolute", transform: "translate(-50%, -100%)" }}
        >
          {props.children}
        </div>
      ) : (
        <div
          style={{
            position: "absolute",
            left: -15,
            top: -35,
            width: 30,
            height: 30,
            borderRadius: 15,
            background: `linear-gradient(${color}, ${color}), ${color}`,
            boxShadow:
              "0 1px 3px rgba(0,0,0,0.25), inset 0 0 0 1.5px rgba(255,255,255,0.9)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <svg width="10" height="16" viewBox="0 0 10 16" aria-hidden>
            <circle cx="5" cy="5" r="4" fill="#ffffff" />
            <rect
              x="4.2"
              y="7"
              width="1.6"
              height="8"
              rx="0.8"
              fill="#ffffff"
            />
          </svg>
        </div>
      )}
      {props.title ? (
        <div
          style={{
            position: "absolute",
            top: 4,
            left: 0,
            transform: "translateX(-50%)",
          }}
        >
          <span
            style={textStyle(12, 600, dark ? "#ffffff" : "#1c1c1e", {
              textShadow: dark
                ? "0 0 2px #000, 0 0 2px #000, 0 0 2px #000"
                : "0 0 2px #fff, 0 0 2px #fff, 0 0 2px #fff",
            })}
          >
            {props.title}
          </span>
        </div>
      ) : null}
    </div>
  );
}

export default Marker;
