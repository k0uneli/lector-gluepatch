'use client';

import {
  useEffect,
  useRef,
  useCallback,
  useImperativeHandle,
  forwardRef,
  type ReactNode,
  type Ref,
} from 'react';
import type { SeekTarget } from '@/components/YouTubePlayer';

export interface VideoPlayerHandle {
  play: () => void;
  pause: () => void;
  seekTo: (seconds: number) => void;
  isPaused: () => boolean;
}

/** A caption for the browser's own renderer, used while the bare video is fullscreen. */
export interface NativeCue {
  startMs: number;
  endMs: number;
  text: string;
  position: 'top' | 'bottom';
}

interface VideoPlayerProps {
  src: string;
  seekTarget: SeekTarget | null;
  onTimeUpdate?: (currentMs: number) => void;
  onPause?: () => void;
  onPlay?: () => void;
  /** Drawn over the video, e.g. subtitles. */
  overlay?: ReactNode;
  /** The frame that holds the video and the overlay; fullscreen targets it. */
  frameRef?: Ref<HTMLDivElement>;
  /**
   * Shown only while the `<video>` element itself is fullscreen, where the
   * overlay cannot follow (a browser that ignores `controlsList`, or iOS).
   */
  nativeCues?: NativeCue[];
}

function isVideoFullscreen(video: HTMLVideoElement): boolean {
  const webkit = video as HTMLVideoElement & { webkitDisplayingFullscreen?: boolean };
  return document.fullscreenElement === video || webkit.webkitDisplayingFullscreen === true;
}

const VideoPlayer = forwardRef<VideoPlayerHandle, VideoPlayerProps>(function VideoPlayer(
  { src, seekTarget, onTimeUpdate, onPause, onPlay, overlay, frameRef, nativeCues },
  ref,
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<TextTrack | null>(null);

  useImperativeHandle(ref, () => ({
    play: () => void videoRef.current?.play().catch(() => {}),
    pause: () => videoRef.current?.pause(),
    seekTo: (seconds: number) => {
      if (videoRef.current) videoRef.current.currentTime = Math.max(0, seconds);
    },
    isPaused: () => videoRef.current?.paused ?? true,
  }));

  useEffect(() => {
    if (!seekTarget || !videoRef.current) return;
    const video = videoRef.current;
    video.currentTime = Math.max(0, seekTarget.seconds);
    video.play().catch(() => {});
  }, [seekTarget]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || typeof VTTCue === 'undefined' || typeof video.addTextTrack !== 'function') return;
    trackRef.current ??= video.addTextTrack('subtitles', 'Subtitles');
    const track = trackRef.current;
    // A track's cue list reads as null while the track is disabled.
    track.mode = 'hidden';
    for (const cue of Array.from(track.cues ?? [])) track.removeCue(cue);
    for (const caption of nativeCues ?? []) {
      const cue = new VTTCue(caption.startMs / 1000, caption.endMs / 1000, caption.text);
      if (caption.position === 'top') cue.line = 0;
      track.addCue(cue);
    }

    const sync = () => {
      track.mode = isVideoFullscreen(video) ? 'showing' : 'hidden';
    };
    sync();
    document.addEventListener('fullscreenchange', sync);
    video.addEventListener('webkitbeginfullscreen', sync);
    video.addEventListener('webkitendfullscreen', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      video.removeEventListener('webkitbeginfullscreen', sync);
      video.removeEventListener('webkitendfullscreen', sync);
    };
  }, [nativeCues]);

  const handleTimeUpdate = useCallback(() => {
    if (!videoRef.current || !onTimeUpdate) return;
    onTimeUpdate(Math.round(videoRef.current.currentTime * 1000));
  }, [onTimeUpdate]);

  return (
    <div
      ref={frameRef}
      data-testid="video-player"
      className="@container relative aspect-video w-full overflow-hidden rounded-xl border border-border bg-black [&:fullscreen]:rounded-none [&:fullscreen]:border-0"
    >
      <video
        ref={videoRef}
        className="h-full w-full"
        src={src}
        controls
        controlsList="nofullscreen"
        onTimeUpdate={handleTimeUpdate}
        onPause={onPause}
        onPlay={onPlay}
      />
      {overlay}
    </div>
  );
});

export default VideoPlayer;
