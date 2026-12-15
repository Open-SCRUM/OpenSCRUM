import { defineConfig } from 'vitepress';

export default defineConfig({
  title: 'OpenSCRUM',
  description: 'An open-source tool for running SCRUM meetings, self-hosted or as a service.',
  cleanUrls: true,
  head: [
    ['link', { rel: 'icon', href: '/favicon.ico', sizes: '48x48' }],
    ['link', { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' }],
  ],
  // Page list in its own file, not a script in every page, which Caddyfile.docs's CSP would block.
  metaChunk: true,
  themeConfig: {
    nav: [
      { text: 'Features', link: '/features/' },
      { text: 'Self-hosting', link: '/self-hosting/installation' },
      { text: 'Changelog', link: '/changelog' },
    ],
    sidebar: [
      {
        text: 'Features',
        items: [
          { text: 'Overview', link: '/features/' },
          { text: 'Getting started', link: '/features/getting-started' },
          { text: 'Sprints', link: '/features/sprints' },
          { text: 'Team insights', link: '/features/insights' },
          { text: 'Planning poker', link: '/features/planning-poker' },
          { text: 'Refinement', link: '/features/refinement' },
          { text: 'Sprint reviews', link: '/features/sprint-reviews' },
          { text: 'Retrospectives', link: '/features/retrospectives' },
          { text: 'Team health checks', link: '/features/health-checks' },
          { text: 'Action items', link: '/features/action-items' },
          { text: 'Daily stand-ups', link: '/features/standups' },
          { text: 'Capacity planning', link: '/features/capacity' },
          { text: 'Exporting summaries', link: '/features/exports' },
          { text: 'Jira and Linear', link: '/features/issue-trackers' },
          { text: 'GitHub Issues', link: '/features/issue-trackers#github' },
          { text: 'Azure DevOps', link: '/features/issue-trackers#azure-devops' },
          { text: 'GitLab Issues', link: '/features/issue-trackers#gitlab' },
          { text: 'Accounts and organisations', link: '/features/accounts-and-organisations' },
          { text: 'Appearance', link: '/features/appearance' },
          { text: 'Data retention', link: '/features/data-retention' },
          { text: 'API', link: '/features/api' },
          { text: 'MCP server', link: '/features/mcp' },
          { text: 'Webhooks', link: '/features/webhooks' },
          { text: 'Zapier and n8n', link: '/features/integrations' },
          { text: 'Slack and Microsoft Teams', link: '/features/chat-notifications' },
          { text: 'Desktop app', link: '/features/desktop-app' },
        ],
      },
      {
        text: 'Self-hosting',
        items: [
          { text: 'Installation', link: '/self-hosting/installation' },
          { text: 'Configuration', link: '/self-hosting/configuration' },
          { text: 'Limits', link: '/self-hosting/limits' },
          { text: 'Upgrading and backups', link: '/self-hosting/upgrading-and-backups' },
          { text: 'Changelog', link: '/changelog' },
          { text: 'Running more than one instance', link: '/self-hosting/scaling' },
          { text: 'The operator dashboard', link: '/self-hosting/operator-dashboard' },
        ],
      },
      {
        text: 'Contributing',
        items: [{ text: 'Translations', link: '/contributing-translations' }],
      },
    ],
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: 'https://github.com/Open-SCRUM/OpenSCRUM' }],
  },
});
