import { defineConfig } from 'vitepress';

const featuresSidebar = [
  {
    text: 'Start here',
    items: [
      { text: 'Overview', link: '/features/' },
      { text: 'Getting started', link: '/features/getting-started' },
      { text: 'Sprints', link: '/features/sprints' },
      { text: 'Desktop app', link: '/features/desktop-app' },
    ],
  },
  {
    text: 'Ceremonies',
    collapsed: false,
    items: [
      { text: 'Planning poker', link: '/features/planning-poker' },
      { text: 'Refinement', link: '/features/refinement' },
      { text: 'Sprint reviews', link: '/features/sprint-reviews' },
      { text: 'Retrospectives', link: '/features/retrospectives' },
      { text: 'Team health checks', link: '/features/health-checks' },
      { text: 'Daily stand-ups', link: '/features/standups' },
      { text: 'Capacity planning', link: '/features/capacity' },
      { text: 'Action items', link: '/features/action-items' },
      { text: 'Team insights', link: '/features/insights' },
    ],
  },
  {
    text: 'Issue trackers',
    collapsed: true,
    items: [
      { text: 'Overview & workflows', link: '/features/issue-trackers' },
      { text: 'Jira (Cloud & Data Center)', link: '/features/trackers/jira' },
      { text: 'Linear', link: '/features/trackers/linear' },
      { text: 'GitHub Issues', link: '/features/trackers/github' },
      { text: 'Azure DevOps', link: '/features/trackers/azure-devops' },
      { text: 'GitLab Issues', link: '/features/trackers/gitlab' },
    ],
  },
  {
    text: 'Integrations & automation',
    collapsed: true,
    items: [
      { text: 'Exporting & publishing', link: '/features/exports' },
      { text: 'Slack & Microsoft Teams', link: '/features/chat-notifications' },
      { text: 'Zapier & n8n', link: '/features/integrations' },
      { text: 'API', link: '/features/api' },
      { text: 'Webhooks', link: '/features/webhooks' },
      { text: 'MCP server', link: '/features/mcp' },
    ],
  },
  {
    text: 'Workspace & security',
    collapsed: true,
    items: [
      { text: 'Accounts & organisations', link: '/features/accounts-and-organisations' },
      { text: 'Appearance', link: '/features/appearance' },
      { text: 'Data retention', link: '/features/data-retention' },
      { text: 'Accessibility', link: '/features/accessibility' },
    ],
  },
];

const selfHostingSidebar = [
  {
    text: 'Deployment',
    items: [
      { text: 'Installation', link: '/self-hosting/installation' },
      { text: 'Configuration', link: '/self-hosting/configuration' },
      { text: 'External apps & SSO', link: '/self-hosting/external-apps' },
      { text: 'Limits & quotas', link: '/self-hosting/limits' },
    ],
  },
  {
    text: 'Operations',
    items: [
      { text: 'Upgrading & backups', link: '/self-hosting/upgrading-and-backups' },
      { text: 'Scaling & zero-downtime', link: '/self-hosting/scaling' },
      { text: 'Operator dashboard', link: '/self-hosting/operator-dashboard' },
      { text: 'Changelog', link: '/changelog' },
    ],
  },
  {
    text: 'Contributing',
    items: [{ text: 'Translations', link: '/contributing-translations' }],
  },
];

export default defineConfig({
  title: 'OpenSCRUM',
  description: 'An open-source tool for running SCRUM meetings, self-hosted or as a service.',
  cleanUrls: true,
  head: [
    ['link', { rel: 'icon', href: '/favicon.ico', sizes: '48x48' }],
    ['link', { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' }],
    ['meta', { name: 'theme-color', content: '#0f1014', media: '(prefers-color-scheme: dark)' }],
    ['meta', { name: 'theme-color', content: '#f8f9fb', media: '(prefers-color-scheme: light)' }],
    ['meta', { property: 'og:site_name', content: 'OpenSCRUM' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:title', content: 'OpenSCRUM — Calm ceremonies. Clear verdicts.' }],
    [
      'meta',
      {
        property: 'og:description',
        content:
          'Open-source SCRUM ceremonies — planning poker, refinement, stand-ups, sprint reviews, retrospectives and health checks — self-hosted or as a service.',
      },
    ],
    ['meta', { property: 'og:image', content: '/og-image.png' }],
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    ['meta', { name: 'twitter:image', content: '/og-image.png' }],
  ],
  // Page list in its own file, not a script in every page, which Caddyfile.docs's CSP would block.
  metaChunk: true,
  themeConfig: {
    logo: '/logo.svg',
    outline: { level: [2, 3], label: 'On this page' },
    nav: [
      { text: 'Features', link: '/features/', activeMatch: '^/features/' },
      { text: 'Self-hosting', link: '/self-hosting/installation', activeMatch: '^/self-hosting/' },
      { text: 'Desktop app', link: '/features/desktop-app' },
      { text: 'Changelog', link: '/changelog' },
    ],
    sidebar: {
      '/features/': featuresSidebar,
      '/self-hosting/': selfHostingSidebar,
      '/changelog': selfHostingSidebar,
      '/contributing-translations': selfHostingSidebar,
    },
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: 'https://github.com/Open-SCRUM/OpenSCRUM' }],
  },
});
