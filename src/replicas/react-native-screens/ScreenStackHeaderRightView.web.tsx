/**
 * Replica of `react-native-screens`' `ScreenStackHeaderRightView`: it renders its
 * children, and `ScreenStackHeaderConfig`'s replica places them in the
 * bar's right slot.
 */
import React from "react";

export function ScreenStackHeaderRightView(props: {
  children?: React.ReactNode;
}) {
  return <>{props.children ?? null}</>;
}

ScreenStackHeaderRightView.__cpHeaderSlot = "right";

export default ScreenStackHeaderRightView;
