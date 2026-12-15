/**
 * Replica of `react-native-screens`' `ScreenStackHeaderLeftView`: it renders its
 * children, and `ScreenStackHeaderConfig`'s replica places them in the
 * bar's left slot.
 */
import React from "react";

export function ScreenStackHeaderLeftView(props: {
  children?: React.ReactNode;
}) {
  return <>{props.children ?? null}</>;
}

ScreenStackHeaderLeftView.__cpHeaderSlot = "left";

export default ScreenStackHeaderLeftView;
