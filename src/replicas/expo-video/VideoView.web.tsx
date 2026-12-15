/**
 * Replica of `expo-video`'s `VideoView`: a neutral frame (the kit plays no
 * video) with AVKit's native controls at rest, or Media3's on Android.
 * Takes `nativeControls` (default true), `contentFit` and `style`; the
 * `player` is ignored.
 */
import React from "react";

import { VideoFrame } from "../_shared/video";

export type VideoViewProps = {
  player?: unknown;
  nativeControls?: boolean;
  contentFit?: "contain" | "cover" | "fill";
  style?: unknown;
  testID?: string;
};

export function VideoView(props: VideoViewProps) {
  return (
    <VideoFrame
      testID={props.testID}
      style={props.style}
      fit={props.contentFit}
      controls={props.nativeControls !== false}
    />
  );
}

export default VideoView;
