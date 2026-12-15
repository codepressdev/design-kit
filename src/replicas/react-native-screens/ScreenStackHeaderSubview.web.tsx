/**
 * Replica of `react-native-screens`' `ScreenStackHeaderSubview`: it renders
 * its children, and `ScreenStackHeaderConfig`'s replica places them in the
 * slot its `type` names (left, right, center, back or searchBar).
 */
import React from "react";

export function ScreenStackHeaderSubview(props: {
  type?: string;
  children?: React.ReactNode;
}) {
  return <>{props.children ?? null}</>;
}

ScreenStackHeaderSubview.__cpHeaderSlot = "subview";

export default ScreenStackHeaderSubview;
