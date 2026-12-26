// Decides whether a GitHub repository is already a portfolio project.
// Pure: no Firebase, no network.

// Shorter names ("app", "web") are too common to say anything.
const MIN_NAME_LENGTH = 4;

// Links may lack a scheme. Returns a URL, or null for anything that is not a web address.
function toUrl(text) {
  const value = typeof text === 'string' ? text.trim() : '';
  if (!value || /^\/(?!\/)/.test(value)) return null;
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(value) ? value : `https://${value.replace(/^\/\//, '')}`);
    return /^https?:$/.test(url.protocol) && url.hostname.includes('.') ? url : null;
  } catch {
    return null;
  }
}

const hostOf = (url) => url.hostname.replace(/^www\./, '');

// -> 'owner/name' as written, or null
function parseRepoUrl(text) {
  const url = toUrl(text);
  if (!url || hostOf(url) !== 'github.com') return null;
  const [, owner, segment = ''] = url.pathname.split('/');
  const name = segment.replace(/\.git$/i, '');
  return /^[\w-]+$/.test(owner) && /^[\w.-]+$/.test(name) ? `${owner}/${name}` : null;
}

function linksIn(project) {
  const links = project && Array.isArray(project.links) ? project.links : [];
  return links.flatMap((link) => (link ? [link.href, link.url] : []));
}

function githubNamesIn(project) {
  const names = linksIn(project).map(parseRepoUrl).filter(Boolean);
  return [...new Set(names.map((name) => name.toLowerCase()))];
}

function normaliseName(text) {
  return typeof text === 'string' ? text.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') : '';
}

// What two addresses of the same site share, or null when the address proves nothing.
function siteKey(text) {
  const url = toUrl(text);
  if (!url || hostOf(url) === 'github.com') return null;
  // Every Play Store app has the same path; only the ID tells them apart.
  const app = hostOf(url) === 'play.google.com' ? `?${url.searchParams.get('id')}` : '';
  return hostOf(url) + url.pathname.replace(/\/+$/, '') + app;
}

// `names`: every full name this repository has had. An exact match on any
// project wins over a probable one.
function matchRepo({ repo, projects, names }) {
  const known = new Set([repo.fullName, ...(names || [])].filter(Boolean).map((name) => name.toLowerCase()));
  const repoName = normaliseName(repo.name);
  const homepage = siteKey(repo.homepage);

  const rules = [
    ['exact', 'The project is already linked to this repository.',
      (p) => repo.repoId != null && p.repoId === repo.repoId],
    ['exact', 'The project links to this repository.',
      (p) => githubNamesIn(p).some((name) => known.has(name))],
    ['probable', 'The project has the same name as this repository.',
      (p) => repoName.length >= MIN_NAME_LENGTH && [p.title, p.id].some((text) => normaliseName(text) === repoName)],
    ['probable', "The project links to this repository's homepage.",
      (p) => homepage !== null && linksIn(p).some((link) => siteKey(link) === homepage)],
  ];
  const candidates = Array.isArray(projects) ? projects.filter(Boolean) : [];
  for (const [match, reason, applies] of rules) {
    const project = candidates.find(applies);
    if (project) return { match, projectId: project.id ?? null, reason };
  }
  return { match: 'none', projectId: null, reason: null };
}

module.exports = { parseRepoUrl, githubNamesIn, normaliseName, matchRepo };
