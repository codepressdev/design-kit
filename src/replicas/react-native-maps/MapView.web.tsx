/**
 * Replica of `react-native-maps`' `MapView`, drawn with no network: a map
 * in Apple Maps' palette (Google Maps' with `provider="google"` or on
 * Android), light or dark, with streets, a main road, a park and water laid
 * out from the region's coordinates so the same region always draws the same
 * map. It is not the real place: what it matches is the look (palette,
 * roads, pins, attribution). Markers (`Marker` children) sit where their
 * coordinates fall in the region, as red balloons with their title below.
 * Takes `region` or `initialRegion`, `mapType`, `userInterfaceStyle`,
 * `showsUserLocation`, `provider`, `style` and `Marker` children.
 */
import React from "react";

import {
  cssBox,
  flatStyle,
  replicaPlatform,
  textStyle,
  useDark,
} from "../_shared/native";

export type Region = {
  latitude: number;
  longitude: number;
  latitudeDelta: number;
  longitudeDelta: number;
};

export type MapViewProps = {
  region?: Region;
  initialRegion?: Region;
  mapType?:
    | "standard"
    | "mutedStandard"
    | "satellite"
    | "hybrid"
    | "terrain"
    | "none";
  userInterfaceStyle?: "light" | "dark";
  showsUserLocation?: boolean;
  provider?: "google" | null;
  style?: unknown;
  testID?: string;
  children?: React.ReactNode;
};

const PALETTES = {
  apple: {
    light: {
      land: "#f7f6f1",
      block: "#efeee8",
      street: "#ffffff",
      road: "#cfd4d4",
      water: "#71cbf5",
      park: "#c7e8b4",
      label: "#56595f",
    },
    dark: {
      land: "#35475c",
      block: "#38475a",
      street: "#4c5a6c",
      road: "#7a8ba2",
      water: "#162b66",
      park: "#2f4d46",
      label: "#c6ccd6",
    },
  },
  google: {
    light: {
      land: "#f5f5f5",
      block: "#eeeeee",
      street: "#ffffff",
      road: "#fdd663",
      water: "#9ecbfe",
      park: "#c3ecb2",
      label: "#5f6368",
    },
    dark: {
      land: "#1f2835",
      block: "#242f3e",
      street: "#38414e",
      road: "#746855",
      water: "#17263c",
      park: "#263c3f",
      label: "#9ca5b3",
    },
  },
};

export type MapFrame = { region: Region; width: number; height: number };

export const MapContext = React.createContext<MapFrame | null>(null);

/** Where a coordinate falls in the map, in points from its top left. */
export function project(frame: MapFrame, latitude: number, longitude: number) {
  const { region, width, height } = frame;
  return {
    x: ((longitude - region.longitude) / region.longitudeDelta + 0.5) * width,
    y: (0.5 - (latitude - region.latitude) / region.latitudeDelta) * height,
  };
}

/** A small deterministic random stream from the region. */
function random(seed: number) {
  let s = Math.floor(Math.abs(seed) * 1e5) % 2147483647 || 1;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}

const DEFAULT_REGION: Region = {
  latitude: 37.78825,
  longitude: -122.4324,
  latitudeDelta: 0.0922,
  longitudeDelta: 0.0421,
};

export function MapView(props: MapViewProps) {
  const systemDark = useDark();
  const dark = props.userInterfaceStyle
    ? props.userInterfaceStyle === "dark"
    : systemDark;
  const google = props.provider === "google" || replicaPlatform() === "android";
  const p = PALETTES[google ? "google" : "apple"][dark ? "dark" : "light"];
  const flat = flatStyle(props.style);
  const width = typeof flat.width === "number" ? flat.width : 360;
  const height = typeof flat.height === "number" ? flat.height : 240;
  const region = props.region ?? props.initialRegion ?? DEFAULT_REGION;
  const frame = { region, width, height };
  const rand = random(region.latitude * 31 + region.longitude * 17);
  // Street spacing grows as the map zooms in (a smaller latitudeDelta).
  const spacing = Math.max(
    14,
    Math.min(48, 0.6 / Math.max(region.latitudeDelta, 0.001)),
  );
  const angle = -30 + rand() * 20;
  const waterSide = rand() > 0.5;
  const streets: React.ReactNode[] = [];
  const span = Math.hypot(width, height);
  for (let at = -span; at < span; at += spacing) {
    streets.push(<line key={`a${at}`} x1={at} y1={-span} x2={at} y2={span} />);
    streets.push(<line key={`b${at}`} x1={-span} y1={at} x2={span} y2={at} />);
  }
  const satellite = props.mapType === "satellite" || props.mapType === "hybrid";
  return (
    <MapContext.Provider value={frame}>
      <div
        data-testid={props.testID}
        style={{
          position: "relative",
          overflow: "hidden",
          width,
          height,
          background: satellite ? "#3d4a3a" : p.land,
          ...cssBox(props.style),
        }}
      >
        <svg
          width={width}
          height={height}
          style={{ position: "absolute", inset: 0 }}
          aria-hidden
        >
          <g
            transform={`translate(${width / 2} ${height / 2}) rotate(${angle})`}
            stroke={p.street}
            strokeWidth={2.5}
          >
            {streets}
          </g>
          <rect
            x={width * (0.12 + rand() * 0.4)}
            y={height * (0.1 + rand() * 0.5)}
            width={spacing * 2.2}
            height={spacing * 1.4}
            fill={p.park}
            transform={`rotate(${angle} ${width / 2} ${height / 2})`}
          />
          <path
            d={
              waterSide
                ? `M ${width * 0.62} 0 C ${width * 0.55} ${height * 0.4}, ${width * 0.72} ${height * 0.7}, ${width * 0.66} ${height} L ${width} ${height} L ${width} 0 Z`
                : `M 0 ${height * 0.7} C ${width * 0.3} ${height * 0.62}, ${width * 0.6} ${height * 0.8}, ${width} ${height * 0.74} L ${width} ${height} L 0 ${height} Z`
            }
            fill={p.water}
          />
          <line
            x1={0}
            y1={height * (0.2 + rand() * 0.6)}
            x2={width}
            y2={height * (0.2 + rand() * 0.6)}
            stroke={p.road}
            strokeWidth={6}
          />
        </svg>
        {props.children}
        {props.showsUserLocation ? (
          <div
            style={{
              position: "absolute",
              left: width / 2 - 9,
              top: height / 2 - 9,
              width: 18,
              height: 18,
              borderRadius: 9,
              background: "#0a84ff",
              border: "3px solid #ffffff",
              boxSizing: "border-box",
              boxShadow: "0 1px 4px rgba(0,0,0,0.3)",
            }}
          />
        ) : null}
        <div
          style={{
            position: "absolute",
            left: 8,
            bottom: 6,
            display: "flex",
            alignItems: "baseline",
            gap: 8,
          }}
        >
          {google ? (
            <span
              style={textStyle(14, 500, dark ? "#ffffff" : "#5f6368", {
                fontFamily: "Roboto, system-ui, sans-serif",
              })}
            >
              Google
            </span>
          ) : (
            <>
              <span
                style={textStyle(14, 600, dark ? "#ffffff" : "#1c1c1e", {
                  opacity: 0.75,
                })}
              >
                {""}Maps
              </span>
              <span
                style={textStyle(10, 500, dark ? "#ffffff" : "#1c1c1e", {
                  opacity: 0.6,
                  textDecoration: "underline",
                })}
              >
                Legal
              </span>
            </>
          )}
        </div>
      </div>
    </MapContext.Provider>
  );
}

export default MapView;
