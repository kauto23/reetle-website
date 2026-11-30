'use client';

/**
 * Pieces shared by the feed card and the article page for live blogs and
 * stories updated after publishing (R-113). Mirrors the app's
 * lib/widgets/live_blog.dart.
 */

import { RefreshCw } from 'lucide-react';
import { useAuth } from '@/contexts/AuthContext';
import { useGuestPreferences } from '@/contexts/GuestPreferencesContext';
import { cn } from '@/lib/utils';
import { clockTime, liveBlogStrings, minutesSince, type LiveBlogStrings } from '@/lib/liveBlog';

/** Live-blog wording in the language the reader is learning. */
export function useLiveBlogStrings(): LiveBlogStrings {
  const { isAuthenticated, user } = useAuth();
  const { preferences } = useGuestPreferences();
  return liveBlogStrings(isAuthenticated ? user?.targetLanguage : preferences.targetLanguage);
}

/** A small coral dot that pulses while the story is live. */
export function LiveDot({ size = 7 }: { size?: number }) {
  return (
    <span className="relative inline-flex shrink-0" style={{ width: size, height: size }} aria-hidden>
      <span className="absolute inset-0 rounded-full bg-accent opacity-60 animate-ping [animation-duration:1.4s]" />
      <span className="relative inline-flex rounded-full bg-accent" style={{ width: size, height: size }} />
    </span>
  );
}

/** "● LIVE" for the card's label row, in place of the topic. */
export function LiveLabel({ strings, className }: { strings: LiveBlogStrings; className?: string }) {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-[5px] font-extrabold tracking-[0.09em] text-accent', className)}>
      <LiveDot size={6} />
      {strings.live}
    </span>
  );
}

/**
 * The band between the headline and the text: LIVE with its last update,
 * "Live coverage has ended", or "Updated 10:42" for a rewritten story.
 */
export function ArticleFreshnessStrip({
  strings,
  isLive,
  liveEnded,
  lastUpdateAt,
  updatedAt,
}: {
  strings: LiveBlogStrings;
  isLive: boolean;
  liveEnded: boolean;
  lastUpdateAt: string | null;
  updatedAt: string | null;
}) {
  if (isLive || liveEnded) {
    const minutes = isLive ? minutesSince(lastUpdateAt) : null;
    return (
      <div
        className={cn(
          'mb-md flex items-center gap-[8px] border-l-[3px] px-[12px] py-[10px] text-[13px]',
          isLive ? 'border-accent bg-accent-light' : 'border-border bg-background',
        )}
      >
        {isLive ? (
          <>
            <LiveDot size={7} />
            <span className="font-extrabold tracking-[0.08em] text-accent">{strings.live}</span>
          </>
        ) : (
          <span className="font-semibold text-text-secondary">{strings.coverageEnded}</span>
        )}
        {minutes != null && (
          <span className="ml-auto font-medium text-text-secondary">{strings.updatedAgo(minutes)}</span>
        )}
      </div>
    );
  }
  const clock = clockTime(updatedAt);
  if (!clock) return null;
  return (
    <div className="mb-md flex items-center gap-[6px] border-l-[3px] border-primary-light bg-primary-light/10 px-[12px] py-[10px] text-[13px] font-bold text-primary">
      <RefreshCw size={13} strokeWidth={2.25} />
      {strings.updatedAt(clock)}
    </div>
  );
}

/** "KEY POINTS" / "LATEST UPDATES" with a rule, inside a live blog. */
export function LiveSectionHeading({ label, isLive = false }: { label: string; isLive?: boolean }) {
  return (
    <div className="flex items-center gap-[8px] pt-[8px] text-[13px] font-extrabold tracking-[0.08em] text-primary select-none">
      {isLive && <LiveDot size={6} />}
      <span>{label}</span>
      <span className="h-px flex-1 bg-border" />
    </div>
  );
}
