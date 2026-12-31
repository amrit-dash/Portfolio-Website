// Opens every link of the draft once and names the ones that lead nowhere.

const { get } = require('./logos');

const TOTAL_MS = 40000;
const AT_ONCE = 8;
const list = (value) => (Array.isArray(value) ? value : []);

// -> [{ href, label, where, route }], `route` being the admin page that has the link
function linksOf(content) {
  const c = content || {};
  const links = [];
  const add = (route, where, label, href) => { if (typeof href === 'string' && href.trim()) links.push({ route, where, label: String(label || 'Link'), href: href.trim() }); };
  list(c.projects).forEach((p) => { if (p && !p.hidden) list(p.links).forEach((l) => l && add('projects', p.title || p.id, l.label, l.href)); });
  list(c.cards).forEach((card) => { if (card) list(card.items).forEach((i) => i && [i.href, ...list(i.links)].forEach((href) => add('cards', card.title || card.eyebrow, i.text, href))); });
  list(c.contact && c.contact.socials).forEach((s) => s && add('contact', 'Contact', s.label || s.icon, s.href));
  list(c.hero && c.hero.ctas).forEach((b) => b && add('hero', 'Hero', b.label, b.href));
  return links.filter(({ href }) => !/^(?:#|mailto:|tel:)/i.test(href));
}

// -> what is wrong with the address, or '' when nothing is. Sites that turn away visitors
// like this one (LinkedIn, Instagram) do not count: the page may well be there.
async function problemOf(href, options) {
  if (!/^https?:\/\//i.test(href)) return 'The address must start with https://';
  try {
    await get(href, { ...options, max: 1024, isCut: true, accept: 'text/html,*/*' });
    return '';
  } catch (error) {
    if (Date.now() >= options.endsAt) return 'Not checked, it took too long';
    const status = Number((/^status (\d+)$/.exec(error.message) || [])[1]);
    if (status === 404 || status === 410) return /^https:\/\/github\.com\//i.test(href) ? 'Not found. It may be a private repository' : 'Page not found';
    if (status >= 500 && status !== 999) return `The site is down (error ${status})`;
    if (status) return '';
    if (error.name === 'TimeoutError') return 'No answer within 8 seconds';
    return 'The site does not answer';
  }
}

// -> { checked, broken: [{ href, label, where, route, problem }] }
async function checkLinks({ content, fetchImpl, lookup, totalMs = TOTAL_MS }) {
  const links = linksOf(content);
  const waiting = [...new Set(links.map(({ href }) => href))];
  const checked = waiting.length;
  const options = { fetchImpl, lookup, endsAt: Date.now() + totalMs };
  const problems = new Map();
  const work = async () => {
    while (waiting.length) {
      const href = waiting.shift();
      problems.set(href, await problemOf(href, options));
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return { checked, broken: links.map((link) => ({ ...link, problem: problems.get(link.href) })).filter(({ problem }) => problem) };
}

const actions = {
  checkLinks: async (_, { db, fetchImpl, lookup }) => {
    const [draft] = await db.getAll(db.doc('content/draft'), { fieldMask: ['projects', 'cards', 'contact', 'hero'].map((name) => `content.${name}`) });
    return { status: 200, body: await checkLinks({ content: draft.exists ? draft.data().content : {}, fetchImpl, lookup }) };
  },
};

module.exports = { checkLinks, linksOf, actions };
