// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

import { readFileSync } from 'node:fs';

// https://astro.build/config
// Canonical origin for the docs site. Flip to the custom domain when it is set up.
const SITE = 'https://react-broadcast-sync-docs.vercel.app';
// Mixpanel project token (public by design). Set MIXPANEL_TOKEN on the docs deployment; unset = no analytics.
const siteAnalyticsScript = readFileSync(
  new URL('./src/scripts/site-analytics.js', import.meta.url),
  'utf8'
).replaceAll('__TOKEN__', process.env.MIXPANEL_TOKEN ?? '');
const OG_IMAGE = `${SITE}/og-image.png`;

const softwareSourceCodeJsonLd = JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'SoftwareSourceCode',
  name: 'react-broadcast-sync',
  description:
    'Sync UI state and user events across browser tabs in React apps - a type-safe abstraction over the native BroadcastChannel API.',
  codeRepository: 'https://github.com/IdanShalem/react-broadcast-sync',
  programmingLanguage: ['TypeScript', 'JavaScript'],
  runtimePlatform: 'React',
  license: 'https://github.com/IdanShalem/react-broadcast-sync/blob/main/LICENSE',
  author: { '@type': 'Person', name: 'Idan Shalem' },
});

const websiteJsonLd = JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'WebSite',
  name: 'react-broadcast-sync documentation',
  url: SITE,
});

export default defineConfig({
  site: SITE,
  integrations: [
    starlight({
      title: 'react-broadcast-sync',
      routeMiddleware: './src/routeData.ts',
      head: [
        { tag: 'meta', attrs: { property: 'og:image', content: OG_IMAGE } },
        { tag: 'meta', attrs: { property: 'og:image:width', content: '1200' } },
        { tag: 'meta', attrs: { property: 'og:image:height', content: '630' } },
        {
          tag: 'meta',
          attrs: { property: 'og:image:alt', content: 'react-broadcast-sync logo and tagline' },
        },
        { tag: 'meta', attrs: { name: 'twitter:image', content: OG_IMAGE } },
        {
          tag: 'script',
          attrs: { type: 'application/ld+json' },
          content: softwareSourceCodeJsonLd,
        },
        { tag: 'script', attrs: { type: 'application/ld+json' }, content: websiteJsonLd },
        { tag: 'script', content: siteAnalyticsScript },
      ],
      logo: {
        src: './src/assets/logo.png',
        alt: 'react-broadcast-sync logo',
      },
      favicon: '/favicon.png',
      social: [
        {
          icon: 'github',
          label: 'GitHub',
          href: 'https://github.com/IdanShalem/react-broadcast-sync',
        },
        {
          icon: 'npm',
          label: 'npm',
          href: 'https://www.npmjs.com/package/react-broadcast-sync',
        },
      ],
      customCss: ['./src/styles/custom.css'],
      components: {
        Header: './src/components/Header.astro',
        Search: './src/components/EditionSearch.astro',
      },
      sidebar: [
        { label: 'Getting Started', slug: 'getting-started' },
        {
          label: 'Concepts',
          items: [
            { label: 'How It Works', slug: 'concepts/how-it-works' },
            { label: 'Messages and Channels', slug: 'concepts/messages-and-channels' },
            { label: 'Tabs and Identity', slug: 'concepts/tabs-and-identity' },
            { label: 'Why Not localStorage?', slug: 'concepts/why-not-localstorage' },
          ],
        },
        {
          label: 'Guides',
          items: [
            { label: 'Use the Hook', slug: 'guides/use-the-hook' },
            { label: 'Use the Provider', slug: 'guides/use-the-provider' },
            { label: 'Hook or Provider?', slug: 'guides/hook-or-provider' },
            { label: 'Sync Shared State', slug: 'guides/sync-shared-state' },
            { label: 'Message Lifecycle', slug: 'guides/message-lifecycle' },
            { label: 'Performance', slug: 'guides/performance' },
            { label: 'Telemetry', slug: 'guides/telemetry' },
            { label: 'Site analytics', slug: 'guides/site-analytics' },
          ],
        },
        {
          label: 'API Reference',
          items: [
            { label: 'useSyncedState (2.2.0+)', slug: 'api/use-synced-state' },
            { label: 'useTabPresence (2.8.0+)', slug: 'api/use-tab-presence' },
            { label: 'useBroadcastChannel', slug: 'api/use-broadcast-channel' },
            { label: 'BroadcastActions', slug: 'api/broadcast-actions' },
            { label: 'BroadcastProvider', slug: 'api/broadcast-provider' },
            { label: 'Types', slug: 'api/types' },
          ],
        },
        {
          label: 'Recipes',
          items: [
            { label: 'Real-time Notifications', slug: 'recipes/notifications' },
            { label: 'Optimistic Task Updates', slug: 'recipes/optimistic-updates' },
            { label: 'Multi-tab Form Sync', slug: 'recipes/form-sync' },
            { label: 'Tab Presence', slug: 'recipes/tab-presence' },
            { label: 'Delivery Acknowledgement', slug: 'recipes/delivery-acknowledgement' },
            { label: 'Late-joining Tabs', slug: 'recipes/late-tabs' },
            { label: 'TanStack Query Invalidation', slug: 'recipes/tanstack-query' },
            { label: 'Cross-tab Logout', slug: 'recipes/cross-tab-logout' },
            { label: 'Typed Channels', slug: 'recipes/typed-channels' },
          ],
        },
        {
          label: 'Tutorial',
          items: [{ label: 'Build the Counter Demo', slug: 'tutorial/build-the-counter-demo' }],
        },
        {
          label: 'Demos',
          items: [
            {
              label: 'Hook demo',
              link: '/demos/hook/',
              attrs: { target: '_blank', rel: 'noopener' },
            },
            {
              label: 'Provider demo',
              link: '/demos/provider/',
              attrs: { target: '_blank', rel: 'noopener' },
            },
          ],
        },
        { label: 'FAQ', slug: 'faq' },
        { label: 'Troubleshooting', slug: 'troubleshooting' },
        { label: 'Changelog and Migration', slug: 'changelog' },
      ],
    }),
  ],
});
