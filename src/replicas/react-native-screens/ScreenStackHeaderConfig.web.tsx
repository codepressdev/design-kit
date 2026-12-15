/**
 * Replica of `react-native-screens`' `ScreenStackHeaderConfig`: the native
 * navigation bar `@react-navigation/native-stack` configures on iOS
 * (UINavigationBar, iOS 26) and Android. Takes `title`, `titleColor`,
 * `titleFontSize`, `titleFontWeight`, `largeTitle`, `largeTitleColor`,
 * `largeTitleFontSize`, `backTitle` (a back button shows when it is set, as
 * when the screen has one to go back to), `hideBackButton`, `color`,
 * `backgroundColor`, `translucent`, `hidden`, `headerLeftBarButtonItems`,
 * `headerRightBarButtonItems`, and the header subviews as children
 * (`ScreenStackHeaderLeftView`, `…RightView`, `…CenterView`,
 * `…BackButtonImage`, or `ScreenStackHeaderSubview` with `type`).
 */
import React from "react";

import { HeaderBar, type BarItem } from "../_shared/header";

export type ScreenStackHeaderConfigProps = {
  title?: string;
  titleColor?: string;
  titleFontSize?: number;
  titleFontWeight?: string;
  largeTitle?: boolean;
  largeTitleColor?: string;
  largeTitleFontSize?: number;
  backTitle?: string;
  backTitleVisible?: boolean;
  hideBackButton?: boolean;
  color?: string;
  backgroundColor?: string;
  translucent?: boolean;
  hidden?: boolean;
  headerLeftBarButtonItems?: BarItem[];
  headerRightBarButtonItems?: BarItem[];
  testID?: string;
  children?: React.ReactNode;
};

type Slot = "left" | "right" | "center" | "back" | "searchBar";

/** The slot a header subview goes in: its replica's marker, or its `type` prop. */
function slotOf(child: React.ReactElement): Slot | null {
  const type = child.type as { __cpHeaderSlot?: Slot } | string;
  const marked = typeof type === "string" ? undefined : type?.__cpHeaderSlot;
  if (marked === "subview")
    return ((child.props as { type?: Slot }).type ?? null) as Slot | null;
  return marked ?? null;
}

export function ScreenStackHeaderConfig(props: ScreenStackHeaderConfigProps) {
  if (props.hidden) return null;
  const slots: Partial<Record<Slot, React.ReactNode>> = {};
  React.Children.forEach(props.children, (child) => {
    if (!React.isValidElement(child)) return;
    const slot = slotOf(child);
    if (slot)
      slots[slot] = (child.props as { children?: React.ReactNode }).children;
  });
  return (
    <HeaderBar
      testID={props.testID}
      title={props.title}
      titleColor={props.titleColor}
      titleFontSize={props.titleFontSize}
      titleFontWeight={props.titleFontWeight}
      largeTitle={props.largeTitle}
      largeTitleColor={props.largeTitleColor}
      largeTitleFontSize={props.largeTitleFontSize}
      showBack={props.backTitle !== undefined && !props.hideBackButton}
      tintColor={props.color}
      backgroundColor={props.backgroundColor}
      transparent={props.translucent}
      left={slots.left}
      right={slots.right}
      center={slots.center}
      leftItems={props.headerLeftBarButtonItems}
      rightItems={props.headerRightBarButtonItems}
    />
  );
}

export default ScreenStackHeaderConfig;
