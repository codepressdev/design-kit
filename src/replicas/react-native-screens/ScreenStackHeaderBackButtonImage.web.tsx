/**
 * Replica of `react-native-screens`' `ScreenStackHeaderBackButtonImage`: it renders its
 * children, and `ScreenStackHeaderConfig`'s replica places them in the
 * bar's back slot.
 */
import React from "react";

export function ScreenStackHeaderBackButtonImage(props: {
  children?: React.ReactNode;
}) {
  return <>{props.children ?? null}</>;
}

ScreenStackHeaderBackButtonImage.__cpHeaderSlot = "back";

export default ScreenStackHeaderBackButtonImage;
