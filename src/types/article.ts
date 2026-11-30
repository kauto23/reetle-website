export interface Article {
  articleId: string;
  headline: string;
  headlineFamiliar: string;
  cefrLevelHeadline: string | null;
  topic: string;
  subtopic: string | null;
  geography: string | null;
  imageLinks: string[];
  imageThumbUrl: string | null;
  createdAt: string | null;
  publishedDate: string | null;
  hoursSinceMostRecent: string | null;
  content: string | null;
  read: boolean;
  contentGenerated: boolean;
  audioGenerated: boolean;
  audioUrl: string | null;
  contentId: string | null;
  position: number | null;
  /** A live blog still being followed (BBC live page). */
  isLive?: boolean;
  /** When the live blog last gained an update (ISO 8601). */
  liveLastUpdateAt?: string | null;
  /** When the story was rewritten after BBC updated it (ISO 8601). */
  updatedAt?: string | null;
  /** Read before its last update: shown as "Updated" rather than "Read". */
  updatedSinceRead?: boolean;
}

/** Live-blog / updated-story state from an article content response. */
export interface ArticleFreshness {
  isLive: boolean;
  updatedAt: string | null;
  live: {
    status: 'live' | 'ended' | string | null;
    lastUpdateAt: string | null;
    keyPoints: string[];
    /** Newest first, in the same order as the timeline in the content. */
    updates: { id: string | null; at: string | null; text: string }[];
  } | null;
}

export interface ArticlesResponse {
  articles: Article[];
  topicMap: Record<string, string>;
  subtopicMap: Record<string, string>;
  geographyMap: Record<string, string>;
  allTranslation: string;
  /** From `translations_map.read_more` — localized "Read more" for topic page links */
  readMoreTranslation?: string;
}
