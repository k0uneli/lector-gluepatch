'use client';

interface SubtitleOverlayProps {
  original: string | null;
  english: string | null;
  /** BCP 47 tag and direction of the lesson's script, for the original line. */
  lang: string;
  dir: 'ltr' | 'rtl';
}

const CAPTION =
  'inline rounded-[0.15em] bg-black/75 px-[0.4em] py-[0.1em] leading-[1.45] text-white [box-decoration-break:clone] [-webkit-box-decoration-break:clone]';

/**
 * Captions drawn over a player. The parent must be `relative` and an `@container`,
 * so the text scales with the player, in fullscreen as well.
 */
export default function SubtitleOverlay({ original, english, lang, dir }: SubtitleOverlayProps) {
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-0 flex flex-col items-center justify-between px-[5%] pt-[3%] pb-[13%] text-center text-[clamp(13px,3.4cqw,40px)]"
    >
      <div className="max-w-full">
        {english && (
          <span data-testid="subtitle-english" lang="en" dir="ltr" className={CAPTION}>
            {english}
          </span>
        )}
      </div>
      <div className="max-w-full">
        {original && (
          <span data-testid="subtitle-original" lang={lang} dir={dir} className={CAPTION}>
            {original}
          </span>
        )}
      </div>
    </div>
  );
}
