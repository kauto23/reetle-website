/**
 * Live blogs (BBC live pages) and stories updated after publishing (R-113).
 * Mirrors the app's lib/widgets/live_blog.dart and live_blog_strings.dart.
 *
 * The API serves live blogs only to clients that send
 * `X-Reetle-Features: live-blogs` (reetle-api app/utils/client_features.py).
 */

/** Must match the API's FEATURES_HEADER and the app's kFeaturesHeader. */
export const FEATURES_HEADER = 'X-Reetle-Features';
/** What the website can show. */
export const SUPPORTED_FEATURES = 'live-blogs';

type Lang = 'es' | 'fr' | 'de' | 'it' | 'en';

const LANG_NAMES: Record<string, Lang> = {
  spanish: 'es',
  french: 'fr',
  german: 'de',
  italian: 'it',
};

function toLang(code: string | null | undefined): Lang {
  const normalized = (code ?? '').toLowerCase();
  for (const lang of ['es', 'fr', 'de', 'it'] as const) {
    if (normalized.startsWith(lang)) return lang;
  }
  return LANG_NAMES[normalized] ?? 'en';
}

/** Wording in the language the reader is learning; English otherwise. */
export function liveBlogStrings(language: string | null | undefined) {
  const lang = toLang(language);
  const pick = (es: string, fr: string, de: string, it: string, en: string) =>
    ({ es, fr, de, it, en })[lang];

  const duration = (minutes: number) => {
    if (minutes >= 24 * 60) {
      const d = Math.floor(minutes / (24 * 60));
      return pick(`${d} d`, `${d} j`, `${d} Tg.`, `${d} g`, `${d} d`);
    }
    if (minutes >= 60) {
      const h = Math.floor(minutes / 60);
      return pick(`${h} h`, `${h} h`, `${h} Std.`, `${h} h`, `${h} h`);
    }
    return pick(`${minutes} min`, `${minutes} min`, `${minutes} Min.`, `${minutes} min`, `${minutes} min`);
  };

  return {
    live: pick('EN DIRECTO', 'EN DIRECT', 'LIVE', 'IN DIRETTA', 'LIVE'),
    keyPoints: pick('PUNTOS CLAVE', 'POINTS CLÉS', 'DAS WICHTIGSTE', 'PUNTI CHIAVE', 'KEY POINTS'),
    latestUpdates: pick(
      'ÚLTIMAS ACTUALIZACIONES',
      'DERNIÈRES MISES À JOUR',
      'NEUESTE MELDUNGEN',
      'ULTIMI AGGIORNAMENTI',
      'LATEST UPDATES',
    ),
    coverageEnded: pick(
      'La cobertura en directo ha terminado',
      'Le direct est terminé',
      'Der Liveticker ist beendet',
      'La diretta è terminata',
      'Live coverage has ended',
    ),
    justNow: pick('ahora', 'à l’instant', 'gerade', 'ora', 'just now'),
    /** "Updated 4 min ago" on a live blog. */
    updatedAgo(minutes: number) {
      if (minutes < 1) {
        return pick('Actualizado ahora mismo', 'Mis à jour à l’instant', 'Gerade aktualisiert', 'Aggiornato ora', 'Updated just now');
      }
      const ago = duration(minutes);
      return pick(`Actualizado hace ${ago}`, `Mis à jour il y a ${ago}`, `Vor ${ago} aktualisiert`, `Aggiornato ${ago} fa`, `Updated ${ago} ago`);
    },
    /** "Updated 10:42" on a story rewritten after BBC updated it. */
    updatedAt(clock: string) {
      return pick(`Actualizado a las ${clock}`, `Mis à jour à ${clock}`, `Aktualisiert um ${clock}`, `Aggiornato alle ${clock}`, `Updated ${clock}`);
    },
    /** The card badge on a read story that has been updated since. */
    updatedBadge: pick('Actualizado', 'Mis à jour', 'Aktualisiert', 'Aggiornato', 'Updated'),
  };
}

export type LiveBlogStrings = ReturnType<typeof liveBlogStrings>;

function parse(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function minutesSince(iso: string | null | undefined, now = Date.now()): number | null {
  const date = parse(iso);
  if (!date) return null;
  return Math.max(0, Math.floor((now - date.getTime()) / 60000));
}

/** "4 min", "2 h", "ahora": the card's time label for a live blog. */
export function liveTimeAgo(iso: string | null | undefined, strings: LiveBlogStrings): string | null {
  const minutes = minutesSince(iso);
  if (minutes == null) return null;
  if (minutes >= 24 * 60) return `${Math.floor(minutes / (24 * 60))} d`;
  if (minutes >= 60) return `${Math.floor(minutes / 60)} h`;
  if (minutes >= 1) return `${minutes} min`;
  return strings.justNow;
}

/** "10:42" in the reader's local time. */
export function clockTime(iso: string | null | undefined): string | null {
  const date = parse(iso);
  if (!date) return null;
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

/** The headings the API writes (article_freshness.LATEST_UPDATES_HEADING). */
const LIVE_HEADINGS = new Set([
  'Latest updates',
  'Últimas actualizaciones',
  'Ultimi aggiornamenti',
  'Dernières mises à jour',
  'Neueste Meldungen',
  'Últimas atualizações',
]);

/** Index of the "Latest updates" paragraph the API puts between key points and timeline. */
export function liveHeadingIndex(paragraphs: string[]): number | null {
  const i = paragraphs.findIndex(p => LIVE_HEADINGS.has(p.trim()));
  return i >= 0 ? i : null;
}

/** Length of the "08:05" stamp at the start of a timeline paragraph ("08:05 – text"), or 0. */
export function liveTimeStampLength(paragraph: string): number {
  const match = /^\d{1,2}:\d{2}(?= – )/.exec(paragraph);
  return match ? match[0].length : 0;
}

/**
 * The API writes update times in UK time. Rewrite them in the reader's own
 * time from the response's update list (newest first, same order as the
 * timeline). "HH:MM" keeps its length, so selection offsets don't move. On any
 * mismatch nothing changes.
 */
export function localiseLiveTimeStamps(
  paragraphs: string[],
  firstUpdate: number,
  updateTimes: (string | null)[],
): string[] {
  const timeline = paragraphs.length - firstUpdate;
  if (timeline <= 0 || timeline !== updateTimes.length) return paragraphs;
  const out = [...paragraphs];
  for (let k = 0; k < timeline; k++) {
    const i = firstUpdate + k;
    const clock = clockTime(updateTimes[k]);
    if (!clock || liveTimeStampLength(out[i]) !== 5) continue;
    out[i] = clock + out[i].substring(5);
  }
  return out;
}
