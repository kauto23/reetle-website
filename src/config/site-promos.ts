/**
 * Sidebar App Store card and `apple-itunes-app` (Safari smart banner).
 * Set to `true` when the iOS app is available on the App Store again.
 */
export const SHOW_APP_STORE_PROMO = true;

const APP_STORE_PAGE = 'https://apps.apple.com/app/reetle/id6747426043';
const APP_STORE_PROVIDER_TOKEN = '127668427';

/**
 * The App Store page tagged as an App Store Connect campaign link (R-087): `ct` names where the
 * link sits, so App Analytics > Campaigns counts views and downloads per placement (only people who
 * share analytics with developers). `public/images/appstore-qr.svg` encodes `appStoreUrl('web-qr')`;
 * regenerate it if this changes.
 */
export function appStoreUrl(campaign: 'web-footer' | 'web-card' | 'web-qr'): string {
  return `${APP_STORE_PAGE}?pt=${APP_STORE_PROVIDER_TOKEN}&ct=${campaign}&mt=8`;
}

/**
 * Slice end used by the hero + sidebar row (index 0 hero, then sidebar slice).
 * Each visible CTA in the sidebar takes the slot of one article.
 */
export function heroRowArticleCount(
  hasApp: boolean,
  showReferralCta: boolean = false,
): number {
  const showAppStore = !hasApp && SHOW_APP_STORE_PROMO;
  const ctaCount = (showAppStore ? 1 : 0) + (showReferralCta ? 1 : 0);
  return 5 - ctaCount;
}
