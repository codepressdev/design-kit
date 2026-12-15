/**
 * Replica of `react-native-video`'s `Video` (its default export): the
 * `poster` image, or a neutral frame (the kit plays no video), with the
 * native controls at rest when `controls` is set. Takes `poster` (a URL or
 * `{ uri }`; v6's `poster={{ source }}` too), `posterResizeMode`,
 * `resizeMode`, `controls` and `style`; `source` and playback props are
 * ignored.
 */
import React from "react";

import { uriOf, VideoFrame } from "../_shared/video";

export type VideoProps = {
  source?: unknown;
  poster?: unknown;
  posterResizeMode?: "contain" | "cover" | "stretch";
  resizeMode?: "contain" | "cover" | "stretch" | "none";
  controls?: boolean;
  paused?: boolean;
  style?: unknown;
  testID?: string;
};

export function Video(props: VideoProps) {
  const poster =
    uriOf(props.poster) ??
    uriOf((props.poster as { source?: unknown } | undefined)?.source);
  const mode = props.posterResizeMode ?? props.resizeMode;
  return (
    <VideoFrame
      testID={props.testID}
      style={props.style}
      poster={poster}
      fit={mode === "cover" ? "cover" : mode === "stretch" ? "fill" : "contain"}
      controls={Boolean(props.controls)}
    />
  );
}

export default Video;
