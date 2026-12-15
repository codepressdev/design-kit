/**
 * Replica of `react-native-screens`' `ScreenStackHeaderSearchBarView`: it renders its
 * children, and `ScreenStackHeaderConfig`'s replica places them in the
 * bar's searchBar slot.
 */
import React from "react";

export function ScreenStackHeaderSearchBarView(props: {
  children?: React.ReactNode;
}) {
  return <>{props.children ?? null}</>;
}

ScreenStackHeaderSearchBarView.__cpHeaderSlot = "searchBar";

export default ScreenStackHeaderSearchBarView;
