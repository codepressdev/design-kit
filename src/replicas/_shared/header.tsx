/**
 * The navigation bar both header replicas draw: iOS 26's (a 62-point bar
 * with a glass back button, a centered title and glass bar buttons, and a
 * 34-point large title row below it when `largeTitle` is set), or Material
 * 3's top app bar on Android (64 dp, back arrow, start-aligned title).
 */
import React from "react";

import {
  ANDROID_FONT,
  Chevron,
  DISPLAY_FONT,
  colorOr,
  glassStyle,
  iosColors,
  materialColors,
  replicaPlatform,
  textStyle,
  useDark,
} from "./native";

export type BarItem = {
  type?: "button" | "menu" | "spacing";
  title?: string;
  label?: string;
  tintColor?: string;
  variant?: "plain" | "done" | "prominent";
  hidesSharedBackground?: boolean;
};

export type HeaderBarProps = {
  title?: React.ReactNode;
  titleColor?: string;
  titleFontSize?: number;
  titleFontWeight?: string;
  largeTitle?: boolean;
  largeTitleColor?: string;
  largeTitleFontSize?: number;
  showBack?: boolean;
  tintColor?: string;
  backgroundColor?: string;
  left?: React.ReactNode;
  right?: React.ReactNode;
  center?: React.ReactNode;
  leftItems?: BarItem[];
  rightItems?: BarItem[];
  transparent?: boolean;
  testID?: string;
};

export const BAR_HEIGHT = 62;
export const LARGE_TITLE_HEIGHT = 52;

function GlassButton({
  children,
  dark,
  round,
  filled,
}: {
  children: React.ReactNode;
  dark: boolean;
  round?: boolean;
  filled?: string;
}) {
  return (
    <div
      style={{
        height: 44,
        minWidth: 44,
        boxSizing: "border-box",
        padding: round ? 0 : "0 15px",
        borderRadius: 22,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 16,
        ...(filled ? { background: filled } : glassStyle(dark)),
      }}
    >
      {children}
    </div>
  );
}

function Items({
  items,
  dark,
  color,
}: {
  items: BarItem[];
  dark: boolean;
  color: string;
}) {
  const shown = items.filter((item) => item.type !== "spacing");
  if (!shown.length) return null;
  const prominent = shown.find(
    (item) => item.variant === "prominent" || item.variant === "done",
  );
  return (
    <GlassButton
      dark={dark}
      filled={
        prominent
          ? colorOr(prominent.tintColor, iosColors(dark).blue)
          : undefined
      }
    >
      {shown.map((item, n) => (
        <span
          key={n}
          style={textStyle(
            17,
            prominent ? 600 : 400,
            prominent ? "#ffffff" : colorOr(item.tintColor, color),
            { letterSpacing: "-0.4px" },
          )}
        >
          {item.title ?? item.label ?? ""}
        </span>
      ))}
    </GlassButton>
  );
}

function AndroidBar(props: HeaderBarProps & { dark: boolean }) {
  const m = materialColors(props.dark);
  const color = colorOr(props.tintColor, m.onSurface);
  const items = (list?: BarItem[]) =>
    (list ?? [])
      .filter((item) => item.type !== "spacing")
      .map((item, n) => (
        <span
          key={n}
          style={textStyle(14, 500, colorOr(item.tintColor, m.primary), {
            fontFamily: ANDROID_FONT,
            padding: "0 12px",
            letterSpacing: "0.1px",
          })}
        >
          {item.title ?? item.label ?? ""}
        </span>
      ));
  return (
    <div
      data-testid={props.testID}
      style={{
        width: "100%",
        height: props.largeTitle ? 112 : 64,
        boxSizing: "border-box",
        background: props.transparent
          ? "transparent"
          : colorOr(props.backgroundColor, m.surface),
        display: "flex",
        flexDirection: "column",
      }}
    >
      <div
        style={{
          height: 64,
          display: "flex",
          alignItems: "center",
          padding: "0 4px",
        }}
      >
        {props.left ??
          (props.showBack ? (
            <div
              style={{
                width: 48,
                height: 48,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
            >
              <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden>
                <path
                  d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"
                  fill={color}
                />
              </svg>
            </div>
          ) : null)}
        <div
          style={{
            flex: 1,
            paddingLeft: props.left || props.showBack ? 4 : 12,
            overflow: "hidden",
          }}
        >
          {props.largeTitle
            ? null
            : (props.center ?? (
                <span
                  style={textStyle(
                    22,
                    400,
                    colorOr(props.titleColor, m.onSurface),
                    { fontFamily: ANDROID_FONT, letterSpacing: "0px" },
                  )}
                >
                  {props.title}
                </span>
              ))}
        </div>
        {items(props.leftItems)}
        {props.right}
        {items(props.rightItems)}
      </div>
      {props.largeTitle ? (
        <div
          style={{
            padding: "0 16px",
            height: 48,
            display: "flex",
            alignItems: "center",
          }}
        >
          <span
            style={textStyle(
              28,
              400,
              colorOr(props.largeTitleColor ?? props.titleColor, m.onSurface),
              { fontFamily: ANDROID_FONT, letterSpacing: "0px" },
            )}
          >
            {props.title}
          </span>
        </div>
      ) : null}
    </div>
  );
}

export function HeaderBar(props: HeaderBarProps) {
  const dark = useDark();
  if (replicaPlatform() === "android")
    return <AndroidBar {...props} dark={dark} />;
  const c = iosColors(dark);
  const tint = colorOr(props.tintColor, c.label);
  const titleColor = colorOr(props.titleColor, c.label);
  const background = props.transparent
    ? "transparent"
    : colorOr(props.backgroundColor, c.background);
  const left =
    props.left ??
    (props.leftItems?.length ? (
      <Items items={props.leftItems} dark={dark} color={tint} />
    ) : props.showBack ? (
      <GlassButton dark={dark} round>
        <Chevron direction="left" color={tint} size={19} weight={2.4} />
      </GlassButton>
    ) : null);
  const right =
    props.right ??
    (props.rightItems?.length ? (
      <Items items={props.rightItems} dark={dark} color={tint} />
    ) : null);
  const title =
    props.center ??
    (props.largeTitle ? null : (
      <span
        style={textStyle(
          props.titleFontSize ?? 17,
          props.titleFontWeight ?? 600,
          titleColor,
          {
            letterSpacing: "-0.4px",
            overflow: "hidden",
            textOverflow: "ellipsis",
          },
        )}
      >
        {props.title}
      </span>
    ));
  return (
    <div data-testid={props.testID} style={{ width: "100%", background }}>
      <div
        style={{
          position: "relative",
          height: BAR_HEIGHT,
          display: "flex",
          alignItems: "center",
          padding: "0 16px",
        }}
      >
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: 0,
            bottom: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
          }}
        >
          {title}
        </div>
        <div
          style={{
            position: "relative",
            display: "flex",
            alignItems: "center",
          }}
        >
          {left}
        </div>
        <div style={{ flex: 1 }} />
        <div
          style={{
            position: "relative",
            display: "flex",
            alignItems: "center",
            gap: 8,
          }}
        >
          {right}
        </div>
      </div>
      {props.largeTitle ? (
        <div
          style={{
            height: LARGE_TITLE_HEIGHT,
            display: "flex",
            alignItems: "flex-end",
            padding: "0 16px 6px",
            boxSizing: "border-box",
          }}
        >
          <span
            style={textStyle(
              props.largeTitleFontSize ?? 34,
              700,
              colorOr(props.largeTitleColor ?? props.titleColor, c.label),
              {
                fontFamily: DISPLAY_FONT,
                letterSpacing: "0.4px",
                lineHeight: 1.2,
              },
            )}
          >
            {props.title}
          </span>
        </div>
      ) : null}
    </div>
  );
}
