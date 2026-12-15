/**
 * Replica of `@react-navigation/elements`' `Header`, which
 * `@react-navigation/native-stack` (and the JS stack, bottom tabs and
 * drawer) render on the web: drawn as the native bar the app shows on the
 * device (iOS 26's navigation bar, or Material's top app bar on Android).
 * Takes `title`, `headerTitle` (a string or a function), `back` (a back
 * button shows when it is set), `headerLeft`, `headerRight` (functions
 * returning elements, drawn on glass), `headerTintColor`,
 * `headerTitleStyle` (`color`, `fontSize`, `fontWeight`), `headerStyle`
 * (`backgroundColor`), `headerTransparent`, `headerShown` and
 * `headerLargeTitle`.
 */
import React from "react";

import { HeaderBar } from "../../_shared/header";
import { flatStyle, glassStyle, useDark } from "../../_shared/native";

type Render = (props: {
  tintColor?: string;
  canGoBack?: boolean;
  label?: string;
  children?: string;
}) => React.ReactNode;

export type HeaderProps = {
  title?: string;
  headerTitle?: string | Render;
  back?: { title?: string; href?: string };
  headerLeft?: Render;
  headerRight?: Render;
  headerTintColor?: string;
  headerTitleStyle?: unknown;
  headerStyle?: unknown;
  headerTransparent?: boolean;
  headerShown?: boolean;
  headerLargeTitle?: boolean;
  testID?: string;
};

function OnGlass({ children }: { children: React.ReactNode }) {
  const dark = useDark();
  return (
    <div
      style={{
        height: 44,
        minWidth: 44,
        padding: "0 12px",
        boxSizing: "border-box",
        borderRadius: 22,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        ...glassStyle(dark),
      }}
    >
      {children}
    </div>
  );
}

export function Header(props: HeaderProps) {
  if (props.headerShown === false) return null;
  const titleStyle = flatStyle(props.headerTitleStyle);
  const tint = props.headerTintColor;
  const title =
    typeof props.headerTitle === "function"
      ? props.headerTitle({ tintColor: tint, children: props.title })
      : (props.headerTitle ?? props.title);
  const left = props.headerLeft?.({
    tintColor: tint,
    canGoBack: Boolean(props.back),
    label: props.back?.title,
  });
  const right = props.headerRight?.({
    tintColor: tint,
    canGoBack: Boolean(props.back),
  });
  return (
    <HeaderBar
      testID={props.testID}
      title={typeof title === "string" ? title : undefined}
      center={typeof title === "string" || title == null ? undefined : title}
      titleColor={titleStyle.color}
      titleFontSize={titleStyle.fontSize}
      titleFontWeight={titleStyle.fontWeight}
      largeTitle={props.headerLargeTitle}
      showBack={Boolean(props.back)}
      tintColor={tint}
      backgroundColor={flatStyle(props.headerStyle).backgroundColor}
      transparent={props.headerTransparent}
      left={left ? <OnGlass>{left}</OnGlass> : undefined}
      right={right ? <OnGlass>{right}</OnGlass> : undefined}
    />
  );
}

export default Header;
