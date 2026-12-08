'use client';

import { useEffect, useRef, type ReactNode, type Ref } from 'react';

/** A seek request. `nonce` changes on every click so seeking to the same
 *  timestamp twice still re-fires the effect. */
export interface SeekTarget {
  seconds: number;
  nonce: number;
}

interface YouTubePlayerProps {
  videoId: string;
  seekTarget: SeekTarget | null;
  /** Playhead in milliseconds, as the embed reports it while it plays or seeks. */
  onTimeUpdate?: (currentMs: number) => void;
  /** Drawn over the video, e.g. subtitles. */
  overlay?: ReactNode;
  /** The frame that holds the video and the overlay; fullscreen targets it. */
  frameRef?: Ref<HTMLDivElement>;
}

const YOUTUBE_ORIGIN = 'https://www.youtube.com';
const LISTEN_RETRY_MS = 250;
const LISTEN_MAX_TRIES = 40;

/**
 * An embedded YouTube player driven purely by the iframe's postMessage command
 * API (`enablejsapi=1`). We deliberately do NOT load YouTube's external
 * `iframe_api` script — that keeps the reader self-contained and lets tests run
 * without any third-party network dependency. The video is streamed by
 * YouTube in the iframe; Lector never downloads or hosts it (#334).
 *
 * `data-seek-seconds` mirrors the last seek target so end-to-end tests can
 * assert that a transcript click drove the player without reaching across the
 * cross-origin iframe boundary.
 */
export default function YouTubePlayer({
  videoId,
  seekTarget,
  onTimeUpdate,
  overlay,
  frameRef,
}: YouTubePlayerProps) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const onTimeUpdateRef = useRef(onTimeUpdate);
  useEffect(() => {
    onTimeUpdateRef.current = onTimeUpdate;
  }, [onTimeUpdate]);

  useEffect(() => {
    if (!seekTarget || !iframeRef.current?.contentWindow) return;
    const win = iframeRef.current.contentWindow;
    const command = (func: string, args: unknown[]) =>
      win.postMessage(JSON.stringify({ event: 'command', func, args }), '*');
    // Seek, then play — matches YouTube's own "click a chapter" behaviour.
    command('seekTo', [Math.max(0, seekTarget.seconds), true]);
    command('playVideo', []);
  }, [seekTarget]);

  // The embed reports its playhead in `infoDelivery` messages once a parent
  // has sent it `listening`; it ignores that message until its player loads.
  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    let heard = false;
    let tries = 0;
    const listen = () => {
      if (heard || tries >= LISTEN_MAX_TRIES) return;
      tries += 1;
      iframe.contentWindow?.postMessage(
        JSON.stringify({ event: 'listening', id: videoId, channel: 'widget' }),
        YOUTUBE_ORIGIN,
      );
    };
    const timer = window.setInterval(listen, LISTEN_RETRY_MS);
    const onLoad = () => {
      heard = false;
      tries = 0;
      listen();
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== iframe.contentWindow || event.origin !== YOUTUBE_ORIGIN) return;
      if (typeof event.data !== 'string') return;
      let data: { event?: string; info?: { currentTime?: unknown } };
      try {
        data = JSON.parse(event.data);
      } catch {
        return;
      }
      heard = true;
      const time = data.info?.currentTime;
      if (data.event === 'infoDelivery' && typeof time === 'number') {
        onTimeUpdateRef.current?.(Math.round(time * 1000));
      }
    };
    iframe.addEventListener('load', onLoad);
    window.addEventListener('message', onMessage);
    return () => {
      window.clearInterval(timer);
      iframe.removeEventListener('load', onLoad);
      window.removeEventListener('message', onMessage);
    };
  }, [videoId]);

  // fs=0 hides YouTube's own fullscreen button: it would fullscreen the bare
  // iframe and leave the overlay behind. The caller offers one on `frameRef`.
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  const src = `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?enablejsapi=1&rel=0&fs=0&origin=${encodeURIComponent(origin)}`;

  return (
    <div
      ref={frameRef}
      data-testid="yt-player"
      data-video-id={videoId}
      data-seek-seconds={seekTarget ? Math.max(0, Math.floor(seekTarget.seconds)) : ''}
      className="@container relative aspect-video w-full overflow-hidden rounded-xl border border-border bg-black [&:fullscreen]:rounded-none [&:fullscreen]:border-0"
    >
      <iframe
        ref={iframeRef}
        className="h-full w-full"
        src={src}
        title="YouTube video player"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
      />
      {overlay}
    </div>
  );
}
