// Finds a company's logo without a model: a free company directory gives the website, and
// the website gives its own icons and header logo. The chosen one is copied into Storage.
// Every address may come from a stranger's page, so it is checked before each request.

const crypto = require('crypto');
const dns = require('dns');
const net = require('net');
const { imageSize } = require('image-size');
const { sniffImage } = require('../agent/multimodal');

const PREFIX = 'public/logos/';
const TIMEOUT_MS = 8000; // one download, redirects included
const TOTAL_MS = 25000; // one search
const MAX_REDIRECTS = 4;
const MAX_PAGE = 1500 * 1024; // only the start of a longer page is read
const MAX_IMAGE = 4 * 1024 * 1024;
const MAX_SVG = 400 * 1024;
const MAX_SITES = 3;
const MAX_PER_SITE = 7; // addresses tried
const MAX_LOGOS = 10; // offered
const MIN_SIDE = 48; // pixels; anything smaller is a browser tab icon
const MAX_PREVIEW = 300 * 1024; // larger ones are shown from their own address

const fail = (code, message) => Object.assign(new Error(message), { code });

/* ---------- requests ---------- */

// The IPv4 rules also cover those addresses written as IPv6 (::ffff:10.0.0.1).
const PRIVATE = new net.BlockList();
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) PRIVATE.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [
  ['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
]) PRIVATE.addSubnet(address, bits, 'ipv6');

const lookupAll = (hostname) => dns.promises.lookup(hostname, { all: true });

// Only https on a public name. A name that changes its address after this check still has to
// show a valid certificate, which nothing on a private network has.
async function checkAddress(url, lookup) {
  const host = url.hostname;
  if (url.protocol !== 'https:' || url.port || url.username || url.password) throw new Error('address not allowed');
  if (!host.includes('.') || host.startsWith('[') || net.isIP(host) || /\.(?:internal|local|localhost)\.?$/i.test(host)) throw new Error('address not allowed');
  const found = await lookup(host);
  if (!found.length || found.some(({ address, family }) => PRIVATE.check(address, family === 6 ? 'ipv6' : 'ipv4'))) throw new Error('address not allowed');
}

async function readBody(res, max, isCut) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) { // leaving the loop early cancels the download
    chunks.push(chunk);
    size += chunk.length;
    if (size > max) {
      if (isCut) break;
      throw new Error('too large');
    }
  }
  return Buffer.concat(chunks).subarray(0, max);
}

// -> { body, url }, `url` being where the redirects ended
async function get(address, { fetchImpl, lookup = lookupAll, max, isCut = false, accept, endsAt }) {
  const signal = AbortSignal.timeout(Math.max(1, Math.min(TIMEOUT_MS, endsAt - Date.now())));
  let url = new URL(address);
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    if (url.protocol === 'http:') url.protocol = 'https:';
    await checkAddress(url, lookup);
    const res = await fetchImpl(url.href, {
      redirect: 'manual', signal, headers: { Accept: accept, 'User-Agent': 'Mozilla/5.0 (compatible; logo-finder/1.0)' },
    });
    try {
      if (res.status === 200) return { body: await readBody(res, max, isCut), url };
      const location = [301, 302, 303, 307, 308].includes(res.status) && res.headers.get('location');
      if (!location) throw new Error(`status ${res.status}`);
      url = new URL(location, url);
    } finally {
      if (res.body && !res.bodyUsed) await res.body.cancel().catch(() => {});
    }
  }
  throw new Error('too many redirects');
}

/* ---------- images ---------- */

// An SVG is a document. One that could run or load anything is refused.
function isPlainSvg(text) {
  return /^\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]{0,2000}?-->\s*)*(?:<!DOCTYPE svg[^>[]*>\s*)?(?:<!--[\s\S]{0,2000}?-->\s*)*<svg[\s>]/i.test(text)
    && !/<script|<foreignObject|<iframe|<!ENTITY|<\?xml-stylesheet|javascript:|@import|[\s"'/]on[a-z]+\s*=/i.test(text)
    && !/(?:href|src)\s*=\s*["']?\s*(?!["'#\s]|data:image\/(?:png|jpe?g|webp|gif))/i.test(text)
    && !/url\(\s*["']?\s*(?!["'#\s])/i.test(text);
}

// -> { mime, ext, width, height }, or throws
function inspect(buffer) {
  let kind = sniffImage(buffer);
  if (!kind && buffer.length <= MAX_SVG && isPlainSvg(buffer.toString('utf8'))) kind = { mime: 'image/svg+xml', ext: 'svg' };
  if (!kind) throw new Error('not an image');
  const { width, height } = imageSize(buffer);
  if (!(width > 0 && height > 0)) throw new Error('not a usable image');
  if (kind.ext !== 'svg' && Math.max(width, height) < MIN_SIDE) throw new Error('too small');
  return { ...kind, width, height };
}

/* ---------- a company's website ---------- */

const plain = (text) => String(text || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
const WEBSITE = /^(?:https?:\/\/)?((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24})(?:[/?#]\S*)?$/i;

// `query` is a company name or the address of its website. -> domains, best first
async function findSites(query, options) {
  const website = WEBSITE.exec(query);
  if (website) return [website[1].toLowerCase()];
  const wanted = plain(query);
  if (!wanted) return [];
  let listed = [];
  try {
    const { body } = await get(`https://autocomplete.clearbit.com/v1/companies/suggest?query=${encodeURIComponent(query)}`, { ...options, max: 200 * 1024, accept: 'application/json' });
    listed = JSON.parse(body.toString('utf8'));
  } catch {
    // The guess below still counts.
  }
  const sites = (Array.isArray(listed) ? listed : [])
    .filter((one) => one && WEBSITE.test(one.domain))
    .map(({ name, domain }) => ({ domain: domain.toLowerCase(), isSame: plain(name) === wanted || plain(domain.split('.')[0]) === wanted }));
  const same = sites.filter(({ isSame }) => isSame);
  // Companies with another name are only offered when none has this one.
  const domains = (same.length ? same : sites).map(({ domain }) => domain);
  if (!same.length) domains.unshift(`${wanted}.com`);
  return [...new Set(domains)].slice(0, MAX_SITES);
}

const attribute = (tag, name) => {
  const found = new RegExp(`(?:^|\\s)${name}\\s{0,9}=\\s{0,9}(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag);
  return found ? (found[1] ?? found[2] ?? found[3]).replace(/&amp;/gi, '&').trim() : '';
};

// -> addresses of images on the page that should be the company's own logo, best first
function logoAddresses(html, pageUrl, query) {
  const found = [];
  const add = (target, rank) => {
    if (!target || /^data:/i.test(target)) return;
    try { found.push({ address: new URL(target, pageUrl).href, rank }); } catch { /* not an address */ }
  };
  const names = [plain(new URL(pageUrl).hostname.replace(/^www\./, '').split('.')[0]), plain(query)].filter((name) => name.length > 2);
  let isFirst = true;
  for (const [tag, kind] of html.matchAll(/<(link|meta|img)\s[^>]{1,4000}>/gi)) {
    const type = kind.toLowerCase();
    if (type === 'link') {
      const rel = attribute(tag, 'rel').toLowerCase();
      const side = parseInt(attribute(tag, 'sizes'), 10) || 0;
      if (rel.includes('apple-touch-icon')) add(attribute(tag, 'href'), 1);
      else if (/\bicon\b/.test(rel) && (side >= 96 || /\.svg(?:$|\?)/i.test(attribute(tag, 'href')))) add(attribute(tag, 'href'), 2);
      // A Shopify shop links its icon scaled down to 32 pixels. Without the size it is the original.
      else if (/\bicon\b/.test(rel) && attribute(tag, 'href').includes('/cdn/shop/')) add(attribute(tag, 'href').replace(/(?<=[?&])(?:crop|height|width)=[^&]*&?/g, '').replace(/[?&]$/, ''), 2);
    } else if (type === 'meta') {
      if (/^og:logo$/i.test(attribute(tag, 'property'))) add(attribute(tag, 'content'), 0);
      if (/^og:image$/i.test(attribute(tag, 'property'))) add(attribute(tag, 'content'), 6);
    } else {
      const src = attribute(tag, 'src') || attribute(tag, 'data-src');
      const file = src.split(/[?#]/)[0].split('/').pop();
      const alt = attribute(tag, 'alt');
      if (!/logo|brand/i.test(`${file} ${alt} ${attribute(tag, 'class')} ${attribute(tag, 'id')}`)) continue;
      // Other logos on the page belong to customers and partners. A long description can name
      // the company beside one of them.
      const own = plain(alt.split(/\s+/).length <= query.split(/\s+/).length + 2 ? file + alt : file);
      if (names.some((name) => own.includes(name))) add(src, 0);
      else if (isFirst) add(src, 3);
      isFirst = false;
    }
  }
  for (const [, target] of html.matchAll(/"logo"\s*:\s*(?:\{[^{}]{0,600}?"url"\s*:\s*)?"(https?:[^"]{5,1000})"/gi)) add(target.replace(/\\\//g, '/').replace(/\\u0026/gi, '&'), 1);
  const seen = new Set();
  return found.sort((a, b) => a.rank - b.rank)
    .filter(({ address }) => !seen.has(address) && seen.add(address));
}

async function logosOfSite(domain, query, options) {
  let listed = [];
  try {
    const { body, url } = await get(`https://${domain}/`, { ...options, max: MAX_PAGE, isCut: true, accept: 'text/html' });
    listed = logoAddresses(body.toString('utf8'), url.href, query);
  } catch {
    // Some sites refuse visitors like this one. Google may still have the icon.
  }
  listed = listed.slice(0, MAX_PER_SITE);
  listed.push({ address: `https://t2.gstatic.com/faviconV2?client=SOCIAL&type=FAVICON&fallback_opts=TYPE,SIZE,URL&url=https://${domain}&size=256`, rank: 4 });
  const logos = await Promise.all(listed.map(async ({ address, rank }) => {
    try {
      const { body } = await get(address, { ...options, max: MAX_IMAGE, accept: 'image/*' });
      return { address, rank, domain, buffer: body, ...inspect(body) };
    } catch {
      return null; // a dead link or something that is not an image is expected
    }
  }));
  // Sites list one icon in many sizes, so only the largest square one counts.
  const isIcon = ({ rank, width, height }) => rank > 0 && rank < 6 && Math.max(width, height) <= 1.1 * Math.min(width, height);
  const [icon] = logos.filter((logo) => logo && isIcon(logo)).sort((a, b) => (b.mime === 'image/svg+xml') - (a.mime === 'image/svg+xml') || b.width - a.width);
  return logos.filter((logo) => logo && (!isIcon(logo) || logo === icon));
}

// The company's own logo or icon in a square: most likely the symbol without the name.
const isSymbol = ({ rank, width, height }) => rank !== 3 && rank < 6 && Math.max(width, height) <= 1.3 * Math.min(width, height);

// -> { sites, logos: [{ url, site, width, height, preview }] }, best first: on each website
// the symbol comes before the logo with the company's name. `preview` is what a page can show without asking the other website.
async function findLogos({ query, fetchImpl, lookup }) {
  const text = typeof query === 'string' ? query.trim().slice(0, 120) : '';
  if (!text) throw fail('invalid-request', 'Type a company name or website first.');
  const options = { fetchImpl, lookup, endsAt: Date.now() + TOTAL_MS };
  const sites = await findSites(text, options);
  const found = (await Promise.all(sites.map((site) => logosOfSite(site, text, options)))).flat();
  const seen = new Set();
  const logos = found
    .map((logo, i) => ({ ...logo, order: sites.indexOf(logo.domain) * 1.5 + logo.rank - (isSymbol(logo) ? 5 : 0) + i / 1000 }))
    .sort((a, b) => a.order - b.order)
    .filter(({ buffer }) => {
      const hash = crypto.createHash('sha256').update(buffer).digest('hex');
      return !seen.has(hash) && seen.add(hash);
    })
    .slice(0, MAX_LOGOS)
    .map(({ address, domain, width, height, mime, buffer }) => ({
      url: address, site: domain, width: Math.round(width), height: Math.round(height),
      preview: buffer.length <= MAX_PREVIEW ? `data:${mime};base64,${buffer.toString('base64')}` : address,
    }));
  return { sites, logos };
}

// Copies the image at `url` into Storage. -> { url, width, height }
async function saveLogo({ url, fetchImpl, bucket, lookup }) {
  let image;
  try {
    const { body } = await get(String(url || '').trim(), { fetchImpl, lookup, max: MAX_IMAGE, accept: 'image/*', endsAt: Date.now() + TOTAL_MS });
    image = { buffer: body, ...inspect(body) };
  } catch {
    throw fail('logo-unusable', 'That address did not give a usable image. Pick another one or upload a file.');
  }
  const path = `${PREFIX}${crypto.createHash('sha256').update(image.buffer).digest('hex').slice(0, 24)}.${image.ext}`;
  await bucket.file(path).save(image.buffer, {
    contentType: image.mime, resumable: false, metadata: { cacheControl: 'public, max-age=31536000' },
  });
  return {
    url: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media`,
    width: Math.round(image.width), height: Math.round(image.height),
  };
}

const actions = {
  findLogos: async ({ query }, { fetchImpl, lookup }) => ({ status: 200, body: await findLogos({ query, fetchImpl, lookup }) }),
  saveLogo: async ({ url }, { fetchImpl, lookup, bucket }) => ({ status: 200, body: await saveLogo({ url, fetchImpl, lookup, bucket }) }),
};

module.exports = { get, findLogos, saveLogo, logoAddresses, isPlainSvg, actions };
