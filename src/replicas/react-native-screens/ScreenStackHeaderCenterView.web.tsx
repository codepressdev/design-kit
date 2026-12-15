/**
 * Replica of `react-native-screens`' `ScreenStackHeaderCenterView`: it renders its
 * children, and `ScreenStackHeaderConfig`'s replica places them in the
 * bar's center slot.
 */
import React from "react";

export function ScreenStackHeaderCenterView(props: {
  children?: React.ReactNode;
}) {
  return <>{props.children ?? null}</>;
}

ScreenStackHeaderCenterView.__cpHeaderSlot = "center";

export default ScreenStackHeaderCenterView;
