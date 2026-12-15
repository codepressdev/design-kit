/**
 * Replica of `@react-native-community/blur`'s `BlurView`: a live blur of
 * what is behind it (CSS `backdrop-filter`) with the tint of the UIKit style
 * `blurType` names (xlight, light, dark, regular, prominent, and the
 * material names such as `chromeMaterialDark`). Takes `blurType` (default
 * dark), `blurAmount` (default 10, the style's own blur; lower is weaker),
 * `overlayColor` (Android), `reducedTransparencyFallbackColor`, `style` and
 * children.
 */
import React from "react";

import { Blur, blurStyle, useBlurDark } from "../../_shared/blur";

export type BlurViewProps = {
  blurType?: string;
  blurAmount?: number;
  overlayColor?: string;
  reducedTransparencyFallbackColor?: string;
  style?: unknown;
  testID?: string;
  children?: React.ReactNode;
};

export function BlurView(props: BlurViewProps) {
  const dark = useBlurDark();
  const amount = props.blurAmount ?? 10;
  return (
    <Blur
      testID={props.testID}
      style={props.style}
      look={blurStyle(props.blurType ?? "dark", dark)}
      strength={Math.min(1, amount / 10)}
      overlayColor={props.overlayColor}
    >
      {props.children}
    </Blur>
  );
}

export default BlurView;
