/** The hosted GitLab.com address, used whenever no self-managed GitLab URL is given. */
export const DEFAULT_GITLAB_URL = 'https://gitlab.com';

/**
 * Turns what someone typed into the base address of a GitLab instance (either
 * GitLab.com or a self-managed GitLab server), or undefined if it is not a
 * valid https address. Leaving it empty defaults to https://gitlab.com.
 * Any https address is accepted, including one with a relative path such as
 * https://git.example.com/gitlab. https only, because the token travels with
 * every request; embedded credentials, query strings and fragments are refused.
 */
export function normaliseGitLabUrl(input?: string | null): string | undefined {
  const trimmed = input?.trim() ?? '';
  if (!trimmed) return DEFAULT_GITLAB_URL;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    return undefined;
  }
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${path}`;
}
