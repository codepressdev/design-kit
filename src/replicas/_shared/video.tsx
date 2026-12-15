/**
 * The video both video replicas draw: a poster image (or a neutral frame,
 * since the kit plays no video) and, when controls are on, the player's
 * native controls as they show after a tap: AVKit's (full screen and AirPlay
 * at the top, back 10 s / play / forward 10 s in the middle, the scrubber
 * at the bottom, over a dimmed frame), or Media3's on Android.
 */
import React from "react";

import { cssBox, replicaPlatform, textStyle } from "./native";

/** The frame drawn when there is no poster: a neutral dark grey. */
export const NEUTRAL_FRAME = "#3a3a3c";

/** AVKit's glass at rest over the dimmed frame. */
const GLASS = "#323233";

function Glass({
  size,
  width,
  children,
  style,
}: {
  size: number;
  width?: number;
  children: React.ReactNode;
  style?: React.CSSProperties;
}) {
  return (
    <div
      style={{
        position: "absolute",
        width: width ?? size,
        height: size,
        borderRadius: size / 2,
        background: GLASS,
        boxShadow: "0 0 0 0.5px rgba(0, 0, 0, 0.35)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        ...style,
      }}
    >
      {children}
    </div>
  );
}

const WHITE = "#ffffff";

/** A circular arrow around "10": back (`flip`) or forward ten seconds. */
function Skip({ forward }: { forward?: boolean }) {
  return (
    <svg
      width="26"
      height="28"
      viewBox="0 0 26 28"
      aria-hidden
      style={{ transform: forward ? "scaleX(-1)" : undefined }}
    >
      <path
        d="M 13 5 A 11 11 0 1 0 24 16"
        fill="none"
        stroke={WHITE}
        strokeWidth="2.2"
        strokeLinecap="round"
        transform="scale(-1 1) translate(-26 0)"
      />
      <path d="M 13 1 L 8 5 L 13 9 Z" fill={WHITE} />
      <text
        x="13"
        y="21"
        textAnchor="middle"
        fontSize="11.5"
        fontWeight="600"
        fill={WHITE}
        style={{
          fontFamily: "-apple-system, 'SF Pro Text', system-ui, sans-serif",
          transform: forward ? "scaleX(-1)" : undefined,
          transformOrigin: "13px 0",
        }}
      >
        10
      </text>
    </svg>
  );
}

function IosControls() {
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        background: "rgba(0, 0, 0, 0.4)",
      }}
    >
      <Glass
        size={37}
        width={98}
        style={{
          top: 9,
          left: 7.5,
          justifyContent: "space-around",
          padding: "0 6px",
          boxSizing: "border-box",
        }}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden>
          <path
            d="M2 2h5M2 2v5M2 2l5 5M14 14h-5M14 14v-5M14 14l-5-5"
            stroke={WHITE}
            strokeWidth="1.8"
            strokeLinecap="round"
            fill="none"
          />
        </svg>
        <svg width="21" height="19" viewBox="0 0 21 19" aria-hidden>
          <path
            d="M5 14H3a1.5 1.5 0 0 1-1.5-1.5v-10A1.5 1.5 0 0 1 3 1h15a1.5 1.5 0 0 1 1.5 1.5v10A1.5 1.5 0 0 1 18 14h-2"
            stroke={WHITE}
            strokeWidth="1.6"
            fill="none"
          />
          <path d="M10.5 10.5L16 18H5z" fill={WHITE} />
        </svg>
      </Glass>
      <Glass
        size={52}
        style={{
          left: "50%",
          top: "50%",
          marginLeft: -98 - 26,
          marginTop: -26,
        }}
      >
        <Skip />
      </Glass>
      <Glass
        size={72}
        style={{ left: "50%", top: "50%", marginLeft: -36, marginTop: -36 }}
      >
        <svg
          width="24"
          height="28"
          viewBox="0 0 24 28"
          aria-hidden
          style={{ marginLeft: 3 }}
        >
          <path
            d="M3 2.5Q3 0.5 5 1.6L22 12.3Q23.6 14 22 15.7L5 26.4Q3 27.5 3 25.5Z"
            fill={WHITE}
          />
        </svg>
      </Glass>
      <Glass
        size={52}
        style={{ left: "50%", top: "50%", marginLeft: 98 - 26, marginTop: -26 }}
      >
        <Skip forward />
      </Glass>
      <Glass
        size={37}
        style={{
          left: 7.5,
          right: 7.5,
          bottom: 6,
          width: "auto",
          justifyContent: "flex-start",
        }}
      >
        <span
          style={textStyle(14, 500, "#5c5c5d", {
            position: "absolute",
            left: 12,
            fontVariantNumeric: "tabular-nums",
          })}
        >
          0:00
        </span>
        <div
          style={{
            position: "absolute",
            left: 46,
            right: 64,
            top: 15,
            height: 7,
            borderRadius: 3.5,
            background: "#ebebeb",
          }}
        />
        <span
          style={textStyle(14, 500, "#5c5c5d", {
            position: "absolute",
            right: 22,
            fontVariantNumeric: "tabular-nums",
          })}
        >
          {"\u22120:00"}
        </span>
        <svg
          width="20"
          height="20"
          viewBox="0 0 20 20"
          aria-hidden
          style={{ position: "absolute", right: 1 }}
        >
          <circle
            cx="10"
            cy="10"
            r="8.6"
            stroke={WHITE}
            strokeWidth="1.6"
            fill={GLASS}
          />
          <path
            d="M10 10L13.5 6"
            stroke={WHITE}
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path
            d="M5 11h1.5M10 5v1.5M13.5 11H15M6.5 7l1 1"
            stroke={WHITE}
            strokeWidth="1.2"
            strokeLinecap="round"
          />
        </svg>
      </Glass>
    </div>
  );
}

function AndroidControls() {
  return (
    <div
      style={{ position: "absolute", inset: 0, background: "rgba(0,0,0,0.4)" }}
    >
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: "50%",
          marginTop: -24,
          display: "flex",
          justifyContent: "center",
          gap: 40,
        }}
      >
        {icon("M6 6h2v12H6zm3.5 6l8.5 6V6z", 40)}
        {icon("M8 5v14l11-7z", 48)}
        {icon("M16 6h2v12h-2zM6 18l8.5-6L6 6z", 40)}
      </div>
      <div style={{ position: "absolute", left: 16, right: 16, bottom: 14 }}>
        <div
          style={{
            height: 4,
            borderRadius: 2,
            background: "rgba(255,255,255,0.35)",
          }}
        />
        <span
          style={textStyle(12, 400, "#ffffff", {
            fontFamily: "Roboto, system-ui, sans-serif",
            marginTop: 6,
            display: "block",
          })}
        >
          0:00 / 0:00
        </span>
      </div>
    </div>
  );
}

export function VideoFrame({
  style,
  poster,
  fit = "contain",
  controls,
  testID,
}: {
  style?: unknown;
  poster?: string;
  fit?: "contain" | "cover" | "fill";
  controls: boolean;
  testID?: string;
}) {
  return (
    <div
      data-testid={testID}
      style={{
        position: "relative",
        overflow: "hidden",
        width: 320,
        height: 180,
        background: poster ? "#000000" : NEUTRAL_FRAME,
        ...cssBox(style),
      }}
    >
      {poster ? (
        <img
          src={poster}
          alt=""
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: fit,
          }}
        />
      ) : null}
      {controls ? (
        replicaPlatform() === "android" ? (
          <AndroidControls />
        ) : (
          <IosControls />
        )
      ) : null}
    </div>
  );
}

/** A poster URL from a `source`-like prop (`"https://…"`, `{ uri }`). */
export function uriOf(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (
    value &&
    typeof value === "object" &&
    typeof (value as { uri?: unknown }).uri === "string"
  )
    return (value as { uri: string }).uri;
  return undefined;
}
