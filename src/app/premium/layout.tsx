import type { Metadata } from 'next';

const PREMIUM_OG_IMAGE = '/images/reetle_facebook_cover.png';

export const metadata: Metadata = {
  title: 'Reetle Premium: Hoy every morning, unlimited audio and practice',
  description: 'Listen to every article, practise as much as you like and get Hoy, your daily news brief, every morning. Add a friend\u2019s referral code and you both get 30 days free.',
  openGraph: {
    title: 'Reetle Premium: Hoy every morning, unlimited audio and practice',
    description: 'Listen to every article, practise as much as you like and get Hoy, your daily news brief, every morning. Add a friend\u2019s referral code and you both get 30 days free.',
    type: 'website',
    siteName: 'Reetle',
    images: [
      {
        url: PREMIUM_OG_IMAGE,
        width: 1200,
        height: 630,
        alt: 'Reetle Premium: Hoy every morning, unlimited audio and practice',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Reetle Premium: Hoy every morning, unlimited audio and practice',
    description: 'Listen to every article, practise as much as you like and get Hoy, your daily news brief, every morning. Add a friend\u2019s referral code and you both get 30 days free.',
    images: [PREMIUM_OG_IMAGE],
  },
};

export default function PremiumLayout({ children }: { children: React.ReactNode }) {
  return children;
}
