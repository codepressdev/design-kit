/**
 * Replica of `expo-blur`'s `BlurView`: a live blur of what is behind it
 * (CSS `backdrop-filter`) with the tint of the UIKit style it maps to.
 * Takes `tint` (default, light, dark, extraLight, regular, prominent, and
 * the system material names), `intensity` (0 to 100, default 50), `style`
 * and children. On Android, without `experimentalBlurMethod`, expo-blur
 * draws a translucent tint and no blur, and so does this replica.
 */
import React from "react";

import { Blur, blurStyle, useBlurDark } from "../_shared/blur";

export type BlurViewProps = {
  tint?: string;
  intensity?: number;
  style?: unknown;
  testID?: string;
  children?: React.ReactNode;
};

export function BlurView(props: BlurViewProps) {
  const dark = useBlurDark();
  return (
    <Blur
      testID={props.testID}
      style={props.style}
      look={blurStyle(props.tint ?? "default", dark)}
      strength={(props.intensity ?? 50) / 100}
    >
      {props.children}
    </Blur>
  );
}

export default BlurView;
