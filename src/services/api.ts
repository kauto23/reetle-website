import { API_BASE_URL } from '@/config/environment';
import { getOrCreateSessionId, getStoredAcquisition } from '@/lib/acquisition';
import type { User, TargetLanguage } from '@/types/user';
import type { Article, ArticleFreshness, ArticlesResponse } from '@/types/article';
import { FEATURES_HEADER, SUPPORTED_FEATURES } from '@/lib/liveBlog';
import type {
  PracticeDomain,
  PracticeQuestion,
  PracticeRating,
  PracticeSubmitResult,
  Feedback,
  GrammarFeedbackIncorrect,
} from '@/types/practice';
import type { Translation } from '@/types/translation';
import type { SubscriptionStatus, ReferralInfo, ReferralApplyResponse, CancelSubscriptionResponse, ResumeSubscriptionResponse } from '@/types/subscription';

// Pre-hydration prefetch (populated by the inline script in app/layout.tsx).
// Lets the initial home-feed requests start during HTML parse and be consumed
// here once React boots, instead of only firing from the contexts' effects.
declare global {
  interface Window {
    __reetlePrefetch?: {
      articles?: Promise<Response> | null;
      articlesAuthed?: boolean;
      articlesKey?: string;
    };
  }
}

/**
 * Consume a prefetched article-summaries Response if it matches this request
 * (same auth mode and identical request body). Returns null otherwise, and is
 * single-use — the entry is cleared so later calls fall back to a fresh fetch.
 */
function takeArticlesPrefetch(authed: boolean, bodyKey: string): Promise<Response> | null {
  if (typeof window === 'undefined') return null;
  const store = window.__reetlePrefetch;
  if (!store || !store.articles) return null;
  if (store.articlesAuthed !== authed || store.articlesKey !== bodyKey) {
    console.log(
      `[API] articles prefetch mismatch – wanted authed=${authed} key=${bodyKey}, ` +
      `had authed=${store.articlesAuthed} key=${store.articlesKey}; falling back to fresh fetch`
    );
    return null;
  }
  console.log('[API] consuming articles prefetch (fired pre-hydration from layout.tsx)');
  const promise = store.articles;
  store.articles = null;
  return promise;
}

// Token storage
const TOKEN_KEY = 'reetle_access_token';

export function getAccessToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(TOKEN_KEY);
}

export function saveAccessToken(token: string): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearAccessToken(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(TOKEN_KEY);
}

// User storage
const USER_KEY = 'reetle_user';

export function getSavedUser(): User | null {
  if (typeof window === 'undefined') return null;
  const data = localStorage.getItem(USER_KEY);
  if (!data) return null;
  try {
    return JSON.parse(data) as User;
  } catch {
    return null;
  }
}

export function saveUser(user: User): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearUser(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(USER_KEY);
}

// Subscription storage. Auth endpoints (login, register, Apple/Google OAuth)
// return a `subscription` block matching GET /subscriptions/status, so we
// persist it at sign-in and reuse it across page loads instead of re-fetching
// the status endpoint. Refreshed on demand via SubscriptionContext.refreshStatus.
const SUBSCRIPTION_KEY = 'reetle_subscription';
/** Fired whenever subscription state is persisted so live UI can resync. */
export const SUBSCRIPTION_UPDATED_EVENT = 'reetle:subscription-updated';

export function getSavedSubscription(): SubscriptionStatus | null {
  if (typeof window === 'undefined') return null;
  const data = localStorage.getItem(SUBSCRIPTION_KEY);
  if (!data) return null;
  try {
    return JSON.parse(data) as SubscriptionStatus;
  } catch {
    return null;
  }
}

export function saveSubscription(status: SubscriptionStatus): void {
  if (typeof window === 'undefined') return;
  localStorage.setItem(SUBSCRIPTION_KEY, JSON.stringify(status));
  window.dispatchEvent(
    new CustomEvent(SUBSCRIPTION_UPDATED_EVENT, { detail: status }),
  );
}

export function clearSubscription(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(SUBSCRIPTION_KEY);
}

// Custom exceptions
export class TokenExpiredError extends Error {
  constructor() {
    super('Token expired');
    this.name = 'TokenExpiredError';
  }
}

/** Checkout refused: this account already has an active reetle.co subscription. */
export class AlreadySubscribedError extends Error {
  constructor() {
    super('Already subscribed');
    this.name = 'AlreadySubscribedError';
  }
}

export class RateLimitError extends Error {
  retryAfter: number;
  constructor(retryAfter: number) {
    super('Rate limit exceeded');
    this.name = 'RateLimitError';
    this.retryAfter = retryAfter;
  }
}

export class GuestQuotaError extends Error {
  used: number;
  limit: number;
  detail: string;
  constructor(message: string, used: number, limit: number, detail: string) {
    super(message);
    this.name = 'GuestQuotaError';
    this.used = used;
    this.limit = limit;
    this.detail = detail;
  }
}

export class NoPracticeQuestionsError extends Error {
  reason: 'no_unsure_words' | 'all_words_mastered' | 'unknown';
  constructor(message: string, reason: 'no_unsure_words' | 'all_words_mastered' | 'unknown') {
    super(message);
    this.name = 'NoPracticeQuestionsError';
    this.reason = reason;
  }
}

export class FreeTierQuotaError extends Error {
  used: number;
  limit: number;
  detail: string;
  resetsAt: string;
  constructor(message: string, used: number, limit: number, detail: string, resetsAt: string) {
    super(message);
    this.name = 'FreeTierQuotaError';
    this.used = used;
    this.limit = limit;
    this.detail = detail;
    this.resetsAt = resetsAt;
  }
}

// Callbacks
let onTokenExpired: (() => void) | null = null;

export function setTokenExpiredCallback(callback: () => void): void {
  onTokenExpired = callback;
}

// Headers
function getHeaders(requireAuth = true): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    [FEATURES_HEADER]: SUPPORTED_FEATURES,
  };
  if (!requireAuth) return headers;

  const token = getAccessToken();
  if (!token) throw new Error('User not authenticated');
  headers['Authorization'] = `Bearer ${token}`;
  return headers;
}

// Response helpers
async function checkForExpiredToken(response: Response): Promise<void> {
  if (response.status === 401) {
    const body = await response.clone().text();
    if (body.includes('expired') || body.includes('invalid')) {
      onTokenExpired?.();
      throw new TokenExpiredError();
    }
  }
}

async function checkRateLimit(response: Response): Promise<void> {
  if (response.status === 429) {
    const body = await response.clone().json().catch(() => ({}));
    // Free-tier daily quota: the body carries used/limit (and optionally resets_at).
    // Match on the presence of these fields rather than a specific error string,
    // since the message wording varies by endpoint and may change.
    if (body.used !== undefined && body.limit !== undefined) {
      throw new FreeTierQuotaError(
        body.error || 'Daily limit reached',
        body.used,
        body.limit,
        body.detail || 'Upgrade for unlimited access.',
        body.resets_at || ''
      );
    }
    const retryAfter = body.retry_after
      ?? parseInt(response.headers.get('Retry-After') || '60', 10);
    throw new RateLimitError(typeof retryAfter === 'number' ? retryAfter : parseInt(retryAfter, 10) || 60);
  }
}

// API call logging: method, endpoint, status, execution time
async function fetchWithLogging(url: string, options: RequestInit = {}): Promise<Response> {
  const method = (options.method || 'GET').toUpperCase();
  const path = url.replace(API_BASE_URL, '').replace(/^\//, '') || url;
  const start = performance.now();
  if (typeof window !== 'undefined') {
    console.log(`[API] ${method} ${path} – start`);
  }
  try {
    const response = await fetch(url, options);
    const elapsed = performance.now() - start;
    if (typeof window !== 'undefined') {
      const level = response.ok ? 'log' : 'warn';
      console[level](`[API] ${method} ${path} – ${response.status} in ${elapsed.toFixed(0)}ms`);
    }
    return response;
  } catch (err) {
    const elapsed = performance.now() - start;
    if (typeof window !== 'undefined') {
      console.error(`[API] ${method} ${path} – error after ${elapsed.toFixed(0)}ms`, err);
    }
    throw err;
  }
}

// ========= AUTH =========

export interface AuthResult {
  user: User;
  accessToken: string;
  /** Subscription block returned by all auth endpoints (same shape as GET /subscriptions/status). */
  subscription: SubscriptionStatus | null;
}

// The API takes the name from Google's verified ID token, so none is sent.
export async function signInWithGoogle(idToken: string, email?: string): Promise<AuthResult> {
  const body: Record<string, unknown> = { id_token: idToken };
  if (email) body.email = email;
  body.device_type = 'web';

  const acquisition = getStoredAcquisition();
  const sessionId = getOrCreateSessionId();
  body.session_id = sessionId;
  body.acquisition = { ...(acquisition || {}), session_id: sessionId };

  const response = await fetchWithLogging(`${API_BASE_URL}/auth/google`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  await checkRateLimit(response);

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || `Sign in failed: ${response.status}`);
  }

  const data = await response.json();
  const user: User = {
    id: String(data.id),
    username: data.username || null,
    givenName: data.given_name || null,
    familyName: data.family_name || null,
    hasCompletedAssessment: data.has_completed_assessment || false,
    cefrLevel: data.cefr_level || null,
    appleUserId: null,
    googleUserId: null,
    email: data.email || email || null,
    familiarLanguage: data.familiar_language || null,
    targetLanguage: data.target_language || null,
    deviceToken: data.device_token || null,
    hasPremium: data.subscription?.is_premium ?? data.has_premium ?? false,
  };

  return { user, accessToken: data.access_token, subscription: data.subscription ?? null };
}

// Apple never puts the name in the ID token and only shares it on the first
// authorization, so the two parts are sent separately when we have them.
export async function signInWithApple(
  idToken: string,
  email?: string,
  givenName?: string,
  familyName?: string,
): Promise<AuthResult> {
  const body: Record<string, unknown> = { id_token: idToken };
  if (email) body.email = email;
  if (givenName) body.given_name = givenName;
  if (familyName) body.family_name = familyName;
  body.device_type = 'web';

  const acquisition = getStoredAcquisition();
  const sessionId = getOrCreateSessionId();
  body.session_id = sessionId;
  body.acquisition = { ...(acquisition || {}), session_id: sessionId };

  const response = await fetchWithLogging(`${API_BASE_URL}/auth/apple`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  await checkRateLimit(response);

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || `Sign in failed: ${response.status}`);
  }

  const appleData = await response.json();
  const user: User = {
    id: String(appleData.id),
    username: appleData.username || null,
    givenName: appleData.given_name || givenName || null,
    familyName: appleData.family_name || familyName || null,
    hasCompletedAssessment: appleData.has_completed_assessment || false,
    cefrLevel: appleData.cefr_level || null,
    appleUserId: null,
    googleUserId: null,
    email: appleData.email || email || null,
    familiarLanguage: appleData.familiar_language || null,
    targetLanguage: appleData.target_language || null,
    deviceToken: appleData.device_token || null,
    hasPremium: appleData.subscription?.is_premium ?? appleData.has_premium ?? false,
  };

  return { user, accessToken: appleData.access_token, subscription: appleData.subscription ?? null };
}

export async function updateLanguage(userId: string, familiarLanguage?: string, targetLanguage?: string): Promise<User> {
  const body: Record<string, unknown> = { user_id: userId };
  if (familiarLanguage) body.familiar_language = familiarLanguage;
  if (targetLanguage) body.target_language = targetLanguage;

  const response = await fetchWithLogging(`${API_BASE_URL}/auth/update-language`, {
    method: 'PUT',
    headers: getHeaders(),
    body: JSON.stringify(body),
  });

  await checkForExpiredToken(response);

  if (!response.ok) throw new Error(`Failed to update language: ${response.status}`);

  const data = await response.json();
  const savedUser = getSavedUser();
  if (!savedUser) throw new Error('No saved user');

  const updatedUser: User = {
    ...savedUser,
    familiarLanguage: data.familiar_language || familiarLanguage || savedUser.familiarLanguage,
    targetLanguage: data.target_language || targetLanguage || savedUser.targetLanguage,
  };

  saveUser(updatedUser);
  return updatedUser;
}

export async function updateCefrLevel(userId: string, cefrLevel: string): Promise<User> {
  const response = await fetchWithLogging(`${API_BASE_URL}/auth/update-cefr-level`, {
    method: 'PUT',
    headers: getHeaders(),
    body: JSON.stringify({ user_id: userId, cefr_level: cefrLevel }),
  });

  await checkForExpiredToken(response);

  if (!response.ok) throw new Error(`Failed to update CEFR level: ${response.status}`);

  const savedUser = getSavedUser();
  if (!savedUser) throw new Error('No saved user');

  const updatedUser: User = { ...savedUser, cefrLevel };
  saveUser(updatedUser);
  return updatedUser;
}

export async function deleteAccount(): Promise<{ success: boolean; message?: string; error?: string }> {
  const response = await fetchWithLogging(`${API_BASE_URL}/auth/delete-account`, {
    method: 'DELETE',
    headers: getHeaders(),
  });

  await checkRateLimit(response);
  const data = await response.json();

  if (response.ok) {
    return { success: true, message: data.message || 'Account deleted successfully' };
  }
  return { success: false, error: data.error || 'Failed to delete account' };
}

// ========= LANGUAGES =========

export async function getTargetLanguages(): Promise<TargetLanguage[]> {
  const response = await fetchWithLogging(`${API_BASE_URL}/languages/target-languages`, {
    headers: getHeaders(false),
  });

  if (!response.ok) return [];

  const data = await response.json();
  return (data.target_languages || []) as TargetLanguage[];
}

// ========= ARTICLES =========

function getTimeSince(dateStr: string): string {
  const now = new Date();
  const date = new Date(dateStr);
  const diffMs = now.getTime() - date.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
  const diffMinutes = Math.floor(diffMs / (1000 * 60));

  if (diffDays > 0) return `${diffDays} d`;
  if (diffHours > 0) return `${diffHours} h`;
  if (diffMinutes > 0) return `${diffMinutes} min`;
  return 'just now';
}

export async function getArticles(options?: { topic?: string; subtopic?: string; sinceId?: string }): Promise<ArticlesResponse> {
  const body: Record<string, unknown> = {};
  if (options?.topic && options.topic !== 'all') body.topic = options.topic;
  if (options?.subtopic) body.subtopic = options.subtopic;
  if (options?.sinceId) body.since_id = options.sinceId;

  const bodyJson = JSON.stringify(body);
  let response: Response | null = null;
  const prefetched = takeArticlesPrefetch(true, bodyJson);
  if (prefetched) {
    response = await prefetched.catch((err) => {
      console.warn('[API] articles prefetch promise rejected, retrying fresh', err);
      return null;
    });
    if (response) {
      console.log(`[API] POST articles/article-summaries – ${response.status} (from prefetch)`);
    }
  }
  if (!response) {
    response = await fetchWithLogging(`${API_BASE_URL}/articles/article-summaries`, {
      method: 'POST',
      headers: getHeaders(),
      body: bodyJson,
      priority: 'high',
    } as RequestInit);
  }

  await checkForExpiredToken(response);
  await checkRateLimit(response);

  if (!response.ok) throw new Error(`Failed to fetch articles: ${response.status}`);

  const data = await response.json();
  const translationsMap = data.translations_map || {};
  const articlesJson = data.articles || [];

  const articles: Article[] = articlesJson.map((item: Record<string, unknown>) => {
    const article: Article = {
      articleId: String(item.article_id || ''),
      headline: String(item.headline || ''),
      headlineFamiliar: String(item.headline_familiar || ''),
      cefrLevelHeadline: item.cefr_level_headline ? String(item.cefr_level_headline) : null,
      topic: String(item.topic || ''),
      subtopic: item.subtopic ? String(item.subtopic) : null,
      geography: item.geography ? String(item.geography) : null,
      imageLinks: Array.isArray(item.image_links)
        ? item.image_links as string[]
        : typeof item.image_links === 'string'
          ? [item.image_links]
          : item.image_link
            ? [String(item.image_link)]
            : item.image_url
              ? [String(item.image_url)]
              : [],
      imageThumbUrl: item.image_thumb_url ? String(item.image_thumb_url) : null,
      createdAt: item.created_at ? String(item.created_at) : null,
      publishedDate: null,
      hoursSinceMostRecent: null,
      content: item.content ? String(item.content) : null,
      read: Boolean(item.read),
      contentGenerated: Boolean(item.content_generated),
      audioGenerated: Boolean(item.audio_generated),
      audioUrl: item.audio_url ? String(item.audio_url) : null,
      contentId: item.content_id != null ? String(item.content_id) : null,
      position: typeof item.position === 'number' ? item.position : null,
      ...freshnessFields(item),
    };

    if (article.createdAt) {
      const date = new Date(article.createdAt);
      const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      article.publishedDate = `${date.getDate()} ${months[date.getMonth()]} ${date.getFullYear()}, ${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
      article.hoursSinceMostRecent = getTimeSince(article.createdAt);
    }

    return article;
  });

  // Sort: positioned articles first (ascending), then by created_at descending
  articles.sort((a, b) => {
    if (a.position !== null && b.position === null) return -1;
    if (a.position === null && b.position !== null) return 1;
    if (a.position !== null && b.position !== null) {
      const cmp = a.position - b.position;
      if (cmp !== 0) return cmp;
    }
    if (a.createdAt && b.createdAt) {
      const cmp = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      if (cmp !== 0) return cmp;
    }
    return a.articleId.localeCompare(b.articleId);
  });

  // Passive resync: article-summaries embeds the same subscription block as
  // GET /subscriptions/status so home-feed loads keep premium state fresh.
  if (data.subscription && typeof data.subscription === 'object') {
    saveSubscription(data.subscription as SubscriptionStatus);
  }

  return {
    articles,
    topicMap: (translationsMap.topics || {}) as Record<string, string>,
    subtopicMap: (translationsMap.subtopics || {}) as Record<string, string>,
    geographyMap: (translationsMap.geography || {}) as Record<string, string>,
    allTranslation: String(translationsMap.all ?? ''),
    readMoreTranslation: String(translationsMap.read_more ?? ''),
  };
}

export async function getArticleContent(
  articleId: string,
  options?: { refresh?: boolean },
): Promise<{ content: string; contentId?: string; articleViewId?: number; freshness?: ArticleFreshness; error?: boolean }> {
  // refresh=1: an open live blog checking for new updates. Not a new open, so
  // the API records no view.
  const query = options?.refresh ? '?refresh=1' : '';
  const response = await fetchWithLogging(`${API_BASE_URL}/articles/content/${articleId}${query}`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({}),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);

  if (!response.ok) {
    return { content: 'Sorry, we could not load the full content for this article.', error: true };
  }

  const data = await response.json();
  if (data.content) {
    let articleViewId: number | undefined;
    if (data.article_view_id != null) {
      articleViewId = typeof data.article_view_id === 'number' ? data.article_view_id : parseInt(data.article_view_id, 10);
    }
    const contentId = data.content_id != null ? String(data.content_id) : undefined;
    return { content: data.content, contentId, articleViewId, freshness: parseFreshness(data) };
  }
  return { content: data.error || 'Failed to load article content.', error: true };
}

// ========= ARTICLE AUDIO =========

export type AudioFetchStatus = 'ready' | 'preparing' | 'not_found';

/**
 * Fetch the signed URL for an article's audio.
 *
 * HTTP 200 → audio ready (this call counts as one listen against the user's daily audio allowance)
 * HTTP 202 → audio is currently being generated; poll again shortly
 * HTTP 404 → audio has not been generated yet; call generateArticleAudio first
 *
 * The returned signed URL is valid for 15 minutes.
 */
export async function getArticleAudio(contentId: string): Promise<{ status: AudioFetchStatus; audioUrl?: string }> {
  const response = await fetchWithLogging(`${API_BASE_URL}/articles/content/${contentId}/audio`, {
    method: 'GET',
    headers: getHeaders(),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);

  if (response.status === 200) {
    const data = await response.json().catch(() => ({}));
    const audioUrl = typeof data.audio_url === 'string' ? data.audio_url : undefined;
    return { status: 'ready', audioUrl };
  }

  if (response.status === 202) {
    return { status: 'preparing' };
  }

  if (response.status === 404) {
    return { status: 'not_found' };
  }

  throw new Error(`Failed to fetch article audio: ${response.status}`);
}

export type AudioGenerateStatus = 'created' | 'exists' | 'preparing';

/**
 * Request generation of TTS audio for an article content.
 *
 * HTTP 201 → audio was generated on this call
 * HTTP 200 → audio already existed
 * HTTP 202 → generation is already in progress (concurrent request)
 *
 * This call does not itself consume a listen; only a successful GET /audio (HTTP 200)
 * that returns a signed URL counts against the daily audio allowance.
 */
export async function generateArticleAudio(contentId: string): Promise<{ status: AudioGenerateStatus }> {
  const response = await fetchWithLogging(`${API_BASE_URL}/articles/content/${contentId}/audio`, {
    method: 'POST',
    headers: getHeaders(),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);

  if (response.status === 201) return { status: 'created' };
  if (response.status === 200) return { status: 'exists' };
  if (response.status === 202) return { status: 'preparing' };

  const err = await response.json().catch(() => ({}));
  throw new Error(err.error || `Failed to generate article audio: ${response.status}`);
}

// ========= GUEST HELPERS =========

async function checkGuestQuota(response: Response): Promise<void> {
  if (response.status === 429) {
    const body = await response.json().catch(() => ({}));
    if (body.used !== undefined && body.limit !== undefined) {
      throw new GuestQuotaError(
        body.error || 'Daily limit reached',
        body.used,
        body.limit,
        body.detail || 'Sign up for unlimited access!'
      );
    }
    const retryAfter = body.retry_after
      ?? parseInt(response.headers.get('Retry-After') || '60', 10);
    throw new RateLimitError(typeof retryAfter === 'number' ? retryAfter : parseInt(retryAfter, 10) || 60);
  }
}

function getGuestHeaders(): Record<string, string> {
  return { 'Content-Type': 'application/json', [FEATURES_HEADER]: SUPPORTED_FEATURES };
}

/** Live-blog and story-update fields of a feed or summary item (R-113). */
function freshnessFields(item: Record<string, unknown>): Pick<Article, 'isLive' | 'liveLastUpdateAt' | 'updatedAt' | 'updatedSinceRead'> {
  return {
    isLive: item.is_live === true,
    liveLastUpdateAt: typeof item.live_last_update_at === 'string' ? item.live_last_update_at : null,
    updatedAt: typeof item.updated_at === 'string' ? item.updated_at : null,
    updatedSinceRead: item.updated_since_read === true,
  };
}

/** Live-blog and story-update state of an article content response (R-113). */
function parseFreshness(data: Record<string, unknown>): ArticleFreshness {
  const live = data.live && typeof data.live === 'object' ? data.live as Record<string, unknown> : null;
  const updates = live && Array.isArray(live.updates) ? live.updates as Record<string, unknown>[] : [];
  return {
    isLive: data.is_live === true,
    updatedAt: typeof data.updated_at === 'string' ? data.updated_at : null,
    live: live
      ? {
          status: typeof live.status === 'string' ? live.status : null,
          lastUpdateAt: typeof live.last_update_at === 'string' ? live.last_update_at : null,
          keyPoints: Array.isArray(live.key_points) ? (live.key_points as unknown[]).map(String) : [],
          updates: updates.map(u => ({
            id: u.id != null ? String(u.id) : null,
            at: typeof u.at === 'string' ? u.at : null,
            text: String(u.text ?? ''),
          })),
        }
      : null,
  };
}

// ========= GUEST ARTICLES =========

export async function getGuestArticles(options?: { maxArticles?: number; sinceId?: string; targetLanguage?: string; familiarLanguage?: string; cefrLevel?: string }): Promise<ArticlesResponse> {
  const body: Record<string, unknown> = {};
  if (options?.maxArticles) body.max_articles = options.maxArticles;
  if (options?.sinceId) body.since_id = options.sinceId;
  if (options?.targetLanguage) body.target_language = options.targetLanguage;
  if (options?.familiarLanguage) body.familiar_language = options.familiarLanguage;
  if (options?.cefrLevel) body.cefr_level = options.cefrLevel;

  const bodyJson = JSON.stringify(body);
  let response: Response | null = null;
  const prefetched = takeArticlesPrefetch(false, bodyJson);
  if (prefetched) {
    response = await prefetched.catch((err) => {
      console.warn('[API] guest articles prefetch promise rejected, retrying fresh', err);
      return null;
    });
    if (response) {
      console.log(`[API] POST articles/guest/article-summaries – ${response.status} (from prefetch)`);
    }
  }
  if (!response) {
    response = await fetchWithLogging(`${API_BASE_URL}/articles/guest/article-summaries`, {
      method: 'POST',
      headers: getGuestHeaders(),
      credentials: 'include',
      body: bodyJson,
      priority: 'high',
    } as RequestInit);
  }

  await checkGuestQuota(response);

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || `Failed to fetch guest articles: ${response.status}`);
  }

  const data = await response.json();
  const translationsMap = data.translations_map || {};
  const articlesJson = data.articles || [];

  const articles: Article[] = articlesJson.map((item: Record<string, unknown>) => {
    const article: Article = {
      articleId: String(item.article_id || ''),
      headline: String(item.headline || ''),
      headlineFamiliar: String(item.headline_familiar || ''),
      cefrLevelHeadline: item.cefr_level_headline ? String(item.cefr_level_headline) : null,
      topic: String(item.topic || ''),
      subtopic: item.subtopic ? String(item.subtopic) : null,
      geography: item.geography ? String(item.geography) : null,
      imageLinks: Array.isArray(item.image_links)
        ? item.image_links as string[]
        : typeof item.image_links === 'string'
          ? [item.image_links]
          : item.image_link
            ? [String(item.image_link)]
            : item.image_url
              ? [String(item.image_url)]
              : [],
      imageThumbUrl: item.image_thumb_url ? String(item.image_thumb_url) : null,
      createdAt: item.created_at ? String(item.created_at) : null,
      publishedDate: null,
      hoursSinceMostRecent: null,
      content: item.content ? String(item.content) : null,
      read: false,
      contentGenerated: Boolean(item.content_generated),
      audioGenerated: Boolean(item.audio_generated),
      audioUrl: item.audio_url ? String(item.audio_url) : null,
      contentId: item.content_id != null ? String(item.content_id) : null,
      position: typeof item.position === 'number' ? item.position : null,
      ...freshnessFields(item),
    };

    if (article.createdAt) {
      const date = new Date(article.createdAt);
      const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      article.publishedDate = `${date.getDate()} ${months[date.getMonth()]} ${date.getFullYear()}, ${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
      article.hoursSinceMostRecent = getTimeSince(article.createdAt);
    }

    return article;
  });

  articles.sort((a, b) => {
    if (a.position !== null && b.position === null) return -1;
    if (a.position === null && b.position !== null) return 1;
    if (a.position !== null && b.position !== null) {
      const cmp = a.position - b.position;
      if (cmp !== 0) return cmp;
    }
    if (a.createdAt && b.createdAt) {
      const cmp = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      if (cmp !== 0) return cmp;
    }
    return a.articleId.localeCompare(b.articleId);
  });

  return {
    articles,
    topicMap: (translationsMap.topics || {}) as Record<string, string>,
    subtopicMap: (translationsMap.subtopics || {}) as Record<string, string>,
    geographyMap: (translationsMap.geography || {}) as Record<string, string>,
    allTranslation: String(translationsMap.all ?? ''),
    readMoreTranslation: String(translationsMap.read_more ?? ''),
  };
}

export async function getGuestArticleContent(articleId: string, targetLanguage?: string, cefrLevel?: string): Promise<{ content: string; freshness?: ArticleFreshness; error?: boolean }> {
  const body: Record<string, unknown> = {};
  if (targetLanguage) body.target_language = targetLanguage;
  if (cefrLevel) body.cefr_level = cefrLevel;

  const response = await fetchWithLogging(`${API_BASE_URL}/articles/guest/content/${articleId}`, {
    method: 'POST',
    headers: getGuestHeaders(),
    credentials: 'include',
    body: JSON.stringify(body),
  });

  await checkGuestQuota(response);

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || `Failed to fetch guest article content: ${response.status}`);
  }

  const data = await response.json();
  if (data.content) {
    return { content: data.content, freshness: parseFreshness(data) };
  }
  return { content: data.error || 'Failed to load article content.', error: true };
}

/**
 * Fetch summary metadata for a single article by ID.
 * Used when navigating directly to an article (e.g. from an ad or shortlink)
 * that is not in the home-feed articles cache.
 */
export async function getSingleArticleSummary(
  articleId: string | number,
  options?: { targetLanguage?: string; familiarLanguage?: string; cefrLevel?: string }
): Promise<Article | null> {
  const params = new URLSearchParams();
  if (options?.targetLanguage) params.set('target_language', options.targetLanguage);
  if (options?.familiarLanguage) params.set('familiar_language', options.familiarLanguage);
  if (options?.cefrLevel) params.set('cefr_level', options.cefrLevel);

  const query = params.toString();
  const url = `${API_BASE_URL}/articles/${articleId}/summary${query ? `?${query}` : ''}`;

  const response = await fetchWithLogging(url, {
    method: 'GET',
    headers: getGuestHeaders(),
  });

  if (!response.ok) {
    return null;
  }

  const item = await response.json();
  const article: Article = {
    articleId: String(item.article_id || ''),
    headline: String(item.headline || ''),
    headlineFamiliar: String(item.headline_familiar || ''),
    cefrLevelHeadline: item.cefr_level_headline ? String(item.cefr_level_headline) : null,
    topic: String(item.topic || ''),
    subtopic: item.subtopic ? String(item.subtopic) : null,
    geography: item.geography ? String(item.geography) : null,
    imageLinks: Array.isArray(item.image_links)
      ? (item.image_links as string[])
      : typeof item.image_links === 'string'
        ? [item.image_links]
        : item.image_link
          ? [String(item.image_link)]
          : item.image_url
            ? [String(item.image_url)]
            : [],
    imageThumbUrl: item.image_thumb_url ? String(item.image_thumb_url) : null,
    createdAt: item.created_at ? String(item.created_at) : null,
    publishedDate: null,
    hoursSinceMostRecent: null,
    content: item.content ? String(item.content) : null,
    read: Boolean(item.read),
    contentGenerated: Boolean(item.content_generated),
    audioGenerated: Boolean(item.audio_generated),
    audioUrl: item.audio_url ? String(item.audio_url) : null,
    contentId: item.content_id != null ? String(item.content_id) : null,
    position: typeof item.position === 'number' ? item.position : null,
    ...freshnessFields(item),
  };

  if (article.createdAt) {
    const date = new Date(article.createdAt);
    const months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    article.publishedDate = `${date.getDate()} ${months[date.getMonth()]} ${date.getFullYear()}, ${date.getHours()}:${String(date.getMinutes()).padStart(2, '0')}`;
    article.hoursSinceMostRecent = getTimeSince(article.createdAt);
  }

  return article;
}

// ========= GUEST TRANSLATIONS =========

export async function getGuestTranslation(
  words: string,
  context: string,
  extendedContext?: string,
  targetLanguage?: string,
  familiarLanguage?: string
): Promise<Translation> {
  const body: Record<string, unknown> = { words, context };
  if (extendedContext) body.extended_context = extendedContext;
  if (targetLanguage) body.target_language = targetLanguage;
  if (familiarLanguage) body.familiar_language = familiarLanguage;

  const response = await fetchWithLogging(`${API_BASE_URL}/translations/guest`, {
    method: 'POST',
    headers: getGuestHeaders(),
    credentials: 'include',
    body: JSON.stringify(body),
  });

  await checkGuestQuota(response);

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || `Failed to get guest translation: ${response.status}`);
  }

  const data = await response.json();
  const item = Array.isArray(data) ? data[0] : data;
  if (item && item.familiar_word && item.explanation) {
    return {
      text: item.familiar_word,
      explanation: item.explanation,
      id: 0,
      status: item.status || null,
      grammar_notes: Array.isArray(item.grammar_notes)
        ? item.grammar_notes.map((n: Record<string, unknown>) => ({
            label: String(n.label || ''),
            title: String(n.title || ''),
            source_word: String(n.source_word || ''),
            why: String(n.why || ''),
          }))
        : [],
    };
  }

  throw new Error('Invalid translation response');
}

// ========= GUEST PRACTICE =========

export async function getGuestArticleQuestions(
  articleId: string,
  numQuestions?: number,
  targetLanguage?: string,
  familiarLanguage?: string,
  cefrLevel?: string
): Promise<PracticeQuestion[]> {
  const body: Record<string, unknown> = {
    article_id: parseInt(articleId, 10),
    num_questions: numQuestions || 6,
  };
  if (targetLanguage) body.target_language = targetLanguage;
  if (familiarLanguage) body.familiar_language = familiarLanguage;
  if (cefrLevel) body.cefr_level = cefrLevel;

  const response = await fetchWithLogging(`${API_BASE_URL}/practice/guest/article-questions`, {
    method: 'POST',
    headers: getGuestHeaders(),
    credentials: 'include',
    body: JSON.stringify(body),
  });

  await checkGuestQuota(response);

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || `Failed to fetch guest article questions: ${response.status}`);
  }

  const data = await response.json();
  const questionsData = Array.isArray(data) ? data : data.questions || [];
  return questionsData.map(parsePracticeQuestion);
}

// ========= TRANSLATIONS =========

export async function getTranslation(words: string, context: string, extendedContext?: string): Promise<Translation> {
  const body: Record<string, unknown> = { words, context };
  if (extendedContext) body.extended_context = extendedContext;

  const response = await fetchWithLogging(`${API_BASE_URL}/translations/`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify(body),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);

  if (!response.ok) throw new Error(`Failed to get translation: ${response.status}`);

  const data = await response.json();

  // Handle array response
  const item = Array.isArray(data) ? data[0] : data;
  if (item && item.familiar_word && item.explanation) {
    return {
      text: item.familiar_word,
      explanation: item.explanation,
      id: item.id || 0,
      status: item.status || null,
      grammar_notes: Array.isArray(item.grammar_notes)
        ? item.grammar_notes.map((n: Record<string, unknown>) => ({
            label: String(n.label || ''),
            title: String(n.title || ''),
            source_word: String(n.source_word || ''),
            why: String(n.why || ''),
          }))
        : [],
    };
  }

  throw new Error('Invalid translation response');
}

export async function rateTranslation(translationId: number, feedback: string): Promise<void> {
  const response = await fetchWithLogging(`${API_BASE_URL}/translations/rate`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({ translation_id: translationId, feedback }),
  });

  if (!response.ok) throw new Error('Failed to rate translation');
}

// ========= PRACTICE =========

/** Fetch the next Vocabulary practice question (strict; no grammar fallback). */
export async function getNextPracticeQuestion(options?: {
  domain?: PracticeDomain;
  /** When true with `domain`, skip fallback to the other domain if depleted. */
  strictDomain?: boolean;
  llm?: string;
}): Promise<PracticeQuestion> {
  const body: Record<string, unknown> = {
    domain: options?.domain ?? 'Vocabulary',
    strict_domain: options?.strictDomain ?? true,
  };
  if (options?.llm) body.llm = options.llm;

  const response = await fetchWithLogging(`${API_BASE_URL}/practice/next`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify(body),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);

  if (response.status === 404) {
    throw new NoPracticeQuestionsError(
      'No practice questions available right now.',
      'unknown'
    );
  }

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || err.detail || `Failed to fetch practice question: ${response.status}`);
  }

  const data = await response.json();
  return parsePracticeQuestion(data);
}

export async function submitPracticeAnswer(params: {
  domain: PracticeDomain;
  questionId: number;
  selectedIndex: number;
  responseTimeMs?: number;
}): Promise<PracticeSubmitResult> {
  const body: Record<string, unknown> = {
    domain: params.domain,
    question_id: params.questionId,
    selected_index: params.selectedIndex,
  };
  if (params.responseTimeMs != null) body.response_time_ms = params.responseTimeMs;

  const response = await fetchWithLogging(`${API_BASE_URL}/practice/submit`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify(body),
  });

  await checkForExpiredToken(response);

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || err.detail || `Failed to submit answer: ${response.status}`);
  }

  const data = await response.json();
  return parsePracticeSubmitResult(data);
}

export async function getPracticeRating(): Promise<PracticeRating> {
  const response = await fetchWithLogging(`${API_BASE_URL}/practice/rating`, {
    method: 'GET',
    headers: getHeaders(),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);

  if (!response.ok) throw new Error(`Failed to fetch practice rating: ${response.status}`);

  const data = await response.json();
  return {
    targetLanguage: String(data.target_language || ''),
    rating: Number(data.rating) || 0,
    band: String(data.band || ''),
  };
}

export async function getArticleQuestions(articleId: string, articleViewId?: number): Promise<PracticeQuestion[]> {
  const body: Record<string, unknown> = {
    article_id: parseInt(articleId, 10),
    num_questions: 6,
  };
  if (articleViewId) body.article_view_id = articleViewId;

  const response = await fetchWithLogging(`${API_BASE_URL}/practice/article-questions`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify(body),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);

  if (!response.ok) throw new Error(`Failed to fetch article questions: ${response.status}`);

  const data = await response.json();
  const questionsData = Array.isArray(data) ? data : data.questions || [];
  return questionsData.map(parsePracticeQuestion);
}

export async function ratePracticeQuestion(params: {
  domain: PracticeDomain;
  questionId: number;
  feedback: 'good' | 'bad';
}): Promise<void> {
  const response = await fetchWithLogging(`${API_BASE_URL}/practice/rate`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({
      domain: params.domain,
      question_id: params.questionId,
      feedback: params.feedback,
    }),
  });

  if (!response.ok) throw new Error('Failed to rate practice question');
}

// ========= STATISTICS =========

import type { StatsTimeframe, QuestionStatsResponse, MasteredWordsStatsResponse, ArticleStatsResponse } from '@/types/stats';

export async function getQuestionStats(timeframe: StatsTimeframe = 'weekly'): Promise<QuestionStatsResponse> {
  const response = await fetchWithLogging(`${API_BASE_URL}/stats/questions`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({ timeframe }),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);
  if (!response.ok) throw new Error('Failed to fetch question stats');
  return response.json();
}

export async function getMasteredWordsStats(timeframe: StatsTimeframe = 'weekly'): Promise<MasteredWordsStatsResponse> {
  const response = await fetchWithLogging(`${API_BASE_URL}/stats/mastered-words`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({ timeframe }),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);
  if (!response.ok) throw new Error('Failed to fetch mastered words stats');
  return response.json();
}

export async function getArticleStats(timeframe: StatsTimeframe = 'weekly'): Promise<ArticleStatsResponse> {
  const response = await fetchWithLogging(`${API_BASE_URL}/stats/articles`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({ timeframe }),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);
  if (!response.ok) throw new Error('Failed to fetch article stats');
  return response.json();
}

// ========= SUBSCRIPTIONS =========

export async function getSubscriptionStatus(): Promise<SubscriptionStatus> {
  const response = await fetchWithLogging(`${API_BASE_URL}/subscriptions/status`, {
    headers: getHeaders(),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);
  if (!response.ok) throw new Error('Failed to fetch subscription status');
  // API returns {"subscription": {...}} — same block shape as auth responses.
  const data = await response.json();
  const block = data?.subscription ?? data;
  if (!block || typeof block !== 'object') {
    throw new Error('Subscription status response missing subscription block');
  }
  return block as SubscriptionStatus;
}

/**
 * Report a payment problem the API can't see by itself (POST
 * /telemetry/purchase-events): the API posts it to #reetle-issues. Best
 * effort: never throws, so it can't get in the way of the page.
 *
 * - `purchase_delayed` with `store_accepted: true`: Stripe took the payment
 *   but Premium wasn't confirmed while the customer waited.
 * - `purchase_issue` with `issue: 'storeProblem'`: checkout couldn't start.
 */
export async function reportPurchaseProblem(
  event: 'purchase_delayed' | 'purchase_issue',
  fields: Record<string, string | number | boolean | undefined> = {},
): Promise<void> {
  try {
    const payload: Record<string, unknown> = { event, platform: 'web', store: 'stripe' };
    for (const [key, value] of Object.entries(fields)) {
      if (value !== undefined) payload[key] = value;
    }
    await fetchWithLogging(`${API_BASE_URL}/telemetry/purchase-events`, {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ events: [payload] }),
    });
  } catch {
    // Telemetry must never break the page.
  }
}

/**
 * Set when this tab is sent to Stripe checkout, so the success page only
 * reports a payment that wasn't confirmed when the customer really came back
 * from paying (not when they reopen the page later).
 */
export const CHECKOUT_STARTED_KEY = 'reetle:checkout-started';

export function markCheckoutStarted(): void {
  try {
    sessionStorage.setItem(CHECKOUT_STARTED_KEY, String(Date.now()));
  } catch {
    // Storage blocked: the success page simply won't report.
  }
}

/** True once per checkout: reading it clears it. */
export function takeCheckoutStarted(): boolean {
  try {
    const started = sessionStorage.getItem(CHECKOUT_STARTED_KEY);
    sessionStorage.removeItem(CHECKOUT_STARTED_KEY);
    return started !== null;
  } catch {
    return false;
  }
}

export async function createCheckoutSession(priceId?: string): Promise<{ checkout_url: string }> {
  const body: Record<string, unknown> = {};
  if (priceId) body.price_id = priceId;

  const response = await fetchWithLogging(`${API_BASE_URL}/subscriptions/create-checkout-session`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify(body),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    // The API found a paid subscription we hadn't recorded yet and recorded
    // it, rather than let the customer pay twice.
    if (response.status === 409 && err.code === 'already_subscribed') {
      throw new AlreadySubscribedError();
    }
    throw new Error(err.error || 'Failed to create checkout session');
  }

  return response.json();
}

export async function cancelSubscription(): Promise<CancelSubscriptionResponse> {
  const response = await fetchWithLogging(`${API_BASE_URL}/subscriptions/cancel`, {
    method: 'POST',
    headers: getHeaders(),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.code || err.error || 'Failed to cancel subscription');
  }

  return response.json();
}

/**
 * Turn auto-renew back on. Stripe resumes server-side; Apple and Google come
 * back with requires_user_action and a management_url to open.
 * Throws an Error whose message is the API `code` on failure.
 */
export async function resumeSubscription(): Promise<ResumeSubscriptionResponse> {
  const response = await fetchWithLogging(`${API_BASE_URL}/subscriptions/resume`, {
    method: 'POST',
    headers: getHeaders(),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.code || err.error || 'resume_failed');
  }

  return response.json();
}

/**
 * Stripe billing portal URL, where a web subscriber updates their card or
 * pays a failed invoice. Throws an Error whose message is the API `code`.
 */
export async function createBillingPortalSession(): Promise<{ url: string }> {
  const response = await fetchWithLogging(`${API_BASE_URL}/subscriptions/billing-portal`, {
    method: 'POST',
    headers: getHeaders(),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.code || err.error || 'billing_portal_unavailable');
  }

  return response.json();
}

// ========= REFERRALS =========

export async function getReferralCode(): Promise<ReferralInfo> {
  const response = await fetchWithLogging(`${API_BASE_URL}/referrals/my-code`, {
    headers: getHeaders(),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);
  if (!response.ok) throw new Error('Failed to fetch referral code');
  return response.json();
}

export async function applyReferralCode(code: string): Promise<ReferralApplyResponse> {
  const response = await fetchWithLogging(`${API_BASE_URL}/referrals/apply`, {
    method: 'POST',
    headers: getHeaders(),
    body: JSON.stringify({ code }),
  });

  await checkForExpiredToken(response);
  await checkRateLimit(response);

  const data = await response.json();

  if (!response.ok) {
    return { status: 'error', message: data.message || 'Failed to apply referral code' };
  }

  return data as ReferralApplyResponse;
}

// ========= HELPERS =========

function parseFeedbackIncorrect(raw: unknown): string | GrammarFeedbackIncorrect {
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.short === 'string') {
      return {
        short: obj.short,
        theWhy: obj.the_why ? String(obj.the_why) : undefined,
        theHow: obj.the_how ? String(obj.the_how) : undefined,
      };
    }
  }
  return String(raw || '');
}

function parseQuestionData(raw: Record<string, unknown>): PracticeQuestion['questionData'] {
  const answerChoices = Array.isArray(raw.answer_choices)
    ? raw.answer_choices.map((c: Record<string, unknown>) => ({
        text: String(c.target_lang || ''),
        textFamiliar: String(c.familiar_lang || ''),
        whyNonsensical: c.why_nonsensical != null ? String(c.why_nonsensical) : null,
      }))
    : [];

  const feedbackData = (raw.feedback || {}) as Record<string, unknown>;
  const feedback: Feedback = {
    correct: String(feedbackData.correct || ''),
    correctFamiliar: feedbackData.correct_familiar ? String(feedbackData.correct_familiar) : undefined,
    incorrect: parseFeedbackIncorrect(feedbackData.incorrect),
    incorrectFamiliar: feedbackData.incorrect_familiar ? String(feedbackData.incorrect_familiar) : undefined,
  };

  return {
    question: String(raw.question || ''),
    questionFamiliar: String(raw.question_familiar || ''),
    instruction: raw.instruction ? String(raw.instruction) : undefined,
    answerChoices,
    correctAnswer: String(raw.correct_answer || ''),
    feedback,
    questionComplete: String(raw.question_complete || ''),
    questionCompleteFamiliar: String(raw.question_complete_familiar || ''),
  };
}

function parsePracticeQuestion(data: Record<string, unknown>): PracticeQuestion {
  // Unified envelope from /practice/next
  if (data.question_data && typeof data.question_data === 'object') {
    const questionData = parseQuestionData(data.question_data as Record<string, unknown>);
    const forecastRaw = data.forecast as Record<string, unknown> | undefined;
    const grammarRaw = data.grammar_context as Record<string, unknown> | undefined;
    const vocabRaw = data.vocab_context as Record<string, unknown> | undefined;
    const conceptRaw = grammarRaw?.concept as Record<string, unknown> | undefined;

    const createdAt =
      (data.created_at as string | undefined) ??
      (data.createdAt as string | undefined) ??
      (data.generated_at as string | undefined) ??
      (grammarRaw?.created_at as string | undefined) ??
      (vocabRaw?.created_at as string | undefined) ??
      null;

    return {
      domain: data.domain === 'Vocabulary' ? 'Vocabulary' : 'Grammar',
      questionId: Number(data.question_id) || 0,
      userRating: data.user_rating != null ? Number(data.user_rating) : undefined,
      userBand: data.user_band ? String(data.user_band) : undefined,
      forecast: forecastRaw ? {
        expectedScore: Number(forecastRaw.expected_score) || 0,
        ifCorrect: {
          ratingAfter: Number((forecastRaw.if_correct as Record<string, unknown>)?.rating_after) || 0,
          change: Number((forecastRaw.if_correct as Record<string, unknown>)?.change) || 0,
        },
        ifIncorrect: {
          ratingAfter: Number((forecastRaw.if_incorrect as Record<string, unknown>)?.rating_after) || 0,
          change: Number((forecastRaw.if_incorrect as Record<string, unknown>)?.change) || 0,
        },
      } : undefined,
      questionData,
      grammarContext: grammarRaw ? {
        answerEventId: Number(grammarRaw.answer_event_id) || 0,
        bankQuestionId: Number(grammarRaw.bank_question_id) || 0,
        questionType: String(grammarRaw.question_type || ''),
        concept: {
          id: Number(conceptRaw?.id) || 0,
          slug: String(conceptRaw?.slug || ''),
          displayName: String(conceptRaw?.display_name || ''),
          description: String(conceptRaw?.description || ''),
          displayOrder: Number(conceptRaw?.display_order) || 0,
        },
        rating: Number(grammarRaw.rating) || 0,
      } : undefined,
      vocabContext: vocabRaw ? {
        vocabQuestionId: Number(vocabRaw.vocab_question_id) || 0,
        unsureWordId: Number(vocabRaw.unsure_word_id) || 0,
        questionType: String(vocabRaw.question_type || ''),
        cefrLevel: String(vocabRaw.cefr_level || ''),
        targetLanguage: String(vocabRaw.target_language || ''),
        familiarLanguage: String(vocabRaw.familiar_language || ''),
        correctStreak: Number(vocabRaw.correct_streak) || 0,
        willMaster: vocabRaw.will_master === true,
      } : undefined,
      createdAt,
    };
  }

  // Flat article-question shape (no unified envelope)
  const questionData = parseQuestionData(data);
  return {
    questionId: Number(data.practice_question_id || data.question_id) || 0,
    questionData,
    vocabContext: data.unsure_word_id ? {
      vocabQuestionId: Number(data.practice_question_id || data.question_id) || 0,
      unsureWordId: Number(data.unsure_word_id) || 0,
      questionType: String(data.question_type || 'fill_in_the_blank'),
      cefrLevel: '',
      targetLanguage: '',
      familiarLanguage: '',
      correctStreak: Number(data.correct_streak) || 0,
      willMaster: data.will_master === true,
    } : undefined,
  };
}

function parsePracticeSubmitResult(data: Record<string, unknown>): PracticeSubmitResult {
  const vocabRaw = data.vocab_context as Record<string, unknown> | undefined;

  return {
    domain: data.domain === 'Vocabulary' ? 'Vocabulary' : 'Grammar',
    isCorrect: data.is_correct === true,
    correctAnswer: String(data.correct_answer || ''),
    feedback: parseFeedbackIncorrect(data.feedback),
    ratingBefore: Number(data.rating_before) || 0,
    ratingAfter: Number(data.rating_after) || 0,
    band: String(data.band || ''),
    expectedScore: data.expected_score != null ? Number(data.expected_score) : undefined,
    vocabContext: vocabRaw ? {
      vocabQuestionId: Number(vocabRaw.vocab_question_id) || 0,
      unsureWordId: Number(vocabRaw.unsure_word_id) || 0,
      questionType: String(vocabRaw.question_type || ''),
      cefrLevel: String(vocabRaw.cefr_level || ''),
      targetLanguage: String(vocabRaw.target_language || ''),
      familiarLanguage: String(vocabRaw.familiar_language || ''),
      correctStreak: Number(vocabRaw.correct_streak) || 0,
      willMaster: vocabRaw.will_master === true,
      mastered: vocabRaw.mastered === true,
    } : undefined,
  };
}
