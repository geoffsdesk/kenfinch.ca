
import type {NextConfig} from 'next';

const nextConfig: NextConfig = {
  /* Permanent redirects for old .php URLs (pre-Next.js site) */
  async redirects() {
    return [
      {
        source: '/index.php',
        destination: '/',
        permanent: true,
      },
      {
        source: '/register.php',
        destination: '/contact',
        permanent: true,
      },
      {
        source: '/investments.php',
        destination: '/',
        permanent: true,
      },
      {
        source: '/blog.php',
        destination: '/blog',
        permanent: true,
      },
      /* Ken is a Mortgage Agent Level 1, never a "mortgage broker": the post was renamed. */
      {
        source: '/blog/why-use-a-realtor-who-is-also-a-mortgage-broker',
        destination: '/blog/why-use-a-realtor-who-is-also-a-mortgage-agent',
        permanent: true,
      },
      /* Affordability calculator lives at /afford (short URL for ads). */
      {
        source: '/mortgage/affordability',
        destination: '/afford',
        permanent: true,
      },
    ];
  },
  /* Baseline security headers for every response. CSP is limited to
     frame-ancestors; the GA4 / Ads / Meta / TikTok pixels need an inventory
     before a script policy can be enforced. */
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          {key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains'},
          {key: 'X-Content-Type-Options', value: 'nosniff'},
          {key: 'X-Frame-Options', value: 'SAMEORIGIN'},
          {key: 'Content-Security-Policy', value: "frame-ancestors 'self'"},
          {key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin'},
          {key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()'},
        ],
      },
    ];
  },
  typescript: {
    ignoreBuildErrors: true,
  },
  eslint: {
    ignoreDuringBuilds: true,
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'placehold.co',
        port: '',
        pathname: '/**',
      },
    ],
  },
  env: {
    // Analytics & tracking pixels
    NEXT_PUBLIC_GA_MEASUREMENT_ID: process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID,
    NEXT_PUBLIC_GOOGLE_ADS_CONVERSION_ID: process.env.NEXT_PUBLIC_GOOGLE_ADS_CONVERSION_ID,
    NEXT_PUBLIC_GOOGLE_ADS_CONTACT_LABEL: process.env.NEXT_PUBLIC_GOOGLE_ADS_CONTACT_LABEL,
    NEXT_PUBLIC_GOOGLE_ADS_EXPERT_LABEL: process.env.NEXT_PUBLIC_GOOGLE_ADS_EXPERT_LABEL,
    NEXT_PUBLIC_GOOGLE_ADS_MORTGAGE_LABEL: process.env.NEXT_PUBLIC_GOOGLE_ADS_MORTGAGE_LABEL,
    NEXT_PUBLIC_GOOGLE_ADS_LEAD_LABEL: process.env.NEXT_PUBLIC_GOOGLE_ADS_LEAD_LABEL,
    NEXT_PUBLIC_GOOGLE_ADS_FINMO_LABEL: process.env.NEXT_PUBLIC_GOOGLE_ADS_FINMO_LABEL,
    NEXT_PUBLIC_META_PIXEL_ID: process.env.NEXT_PUBLIC_META_PIXEL_ID,
    NEXT_PUBLIC_TIKTOK_PIXEL_ID: process.env.NEXT_PUBLIC_TIKTOK_PIXEL_ID,
  }
};

export default nextConfig;
