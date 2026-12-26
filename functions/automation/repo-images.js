// Finds a repository's screenshots and logo, copies them into Storage, deletes them.
// Generated pictures are checked and stored here as well.
// README text comes from strangers, so every address is checked against GitHub's own
// image hosts before each request, redirects included. No GitHub token is sent.

const crypto = require('crypto');
const { imageSize } = require('image-size');
const { sniffImage } = require('../agent/multimodal');

const PREFIX = 'public/review/';
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const MAX_ATTEMPTS = 20; // addresses tried per source (README, folders)
const MAX_HELD = 64 * 1024 * 1024; // bytes kept in memory before storing
const TIMEOUT_MS = 15000; // one download, redirects and body included
const TOTAL_MS = 60000; // all downloads for one repository
const WIDE = 400; // pixels; anything narrower is only good as a thumbnail
const MAX_README = 300000; // characters searched for images

const RAW_HOST = 'raw.githubusercontent.com';
const IMAGE_HOSTS = new Set([
  RAW_HOST,
  'user-images.githubusercontent.com',
  'private-user-images.githubusercontent.com',
  'camo.githubusercontent.com',
]);
// Where both kinds of attachment address (see isAttachment) redirect (checked 2026-12-26).
const ATTACHMENT_BUCKET = 'github-production-user-asset-6210df.s3.amazonaws.com';

/* ---------- README links ---------- */

// Every repeat is bounded, so a hostile README cannot make these run for long.
const ALT = String.raw`((?:[^\[\]]|\[[^\[\]]{0,200}\]){0,500})`;
const TARGET = String.raw`(?:<([^<>\n]{1,2000})>|((?:[^\s()<>\\]|\\.|\([^\s()]{0,200}\)){1,2000}))`;
const IMAGE = new RegExp(
  String.raw`!\[${ALT}\](?:\(\s{0,20}${TARGET}|\[([^\[\]]{0,200})\])?`
  + String.raw`|<img\b((?:"[^"]{0,2000}"|'[^']{0,2000}'|[^>"']){0,4000})>`, 'gi',
);
const DEFINITION = /^ {0,3}\[([^[\]]{1,200})\]:\s{0,20}(?:<([^<>\n]{1,2000})>|(\S{1,2000}))/gm;
const SRC = /(?:^|["'\s])src\s{0,20}=\s{0,20}(?:"([^"]*)"|'([^']*)'|([^\s"']+))/i;

// Blanks code and HTML comments in one pass, so neither can hide what follows the other.
function visibleText(text) {
  let fence = null;
  let inComment = false;
  return text.split(/\r\n?|\n/).map((line) => {
    if (!inComment) {
      const [, mark = '', rest = ''] = /^\s*(`{3,}|~{3,})(.*)/s.exec(line) || [];
      if (fence) {
        if (mark[0] === fence[0] && mark.length >= fence.length && !rest.trim()) fence = null;
        return '';
      }
      if (mark && !(mark[0] === '`' && rest.includes('`'))) {
        fence = mark;
        return '';
      }
    }
    let visible = '';
    let at = 0;
    const next = /`{1,2}[^`]+`{1,2}|<!--/g;
    while (at < line.length) {
      if (inComment) {
        const end = line.indexOf('-->', at);
        if (end < 0) break;
        inComment = false;
        at = end + 3;
      }
      next.lastIndex = at;
      const hit = next.exec(line);
      visible += `${line.slice(at, hit ? hit.index : line.length)} `;
      if (!hit) break;
      inComment = hit[0] === '<!--';
      at = next.lastIndex;
    }
    return visible;
  }).join('\n');
}

const labelKey = (label) => label.trim().replace(/\s+/g, ' ').toLowerCase();
const unescape = (target) => target.replace(/\\([!-/:-@[-`{-~])/g, '$1');

function imageTargets(readme) {
  const text = visibleText(readme);
  const definitions = new Map();
  for (const [, label, angled, plain] of text.matchAll(DEFINITION)) {
    const key = labelKey(label);
    if (!definitions.has(key)) definitions.set(key, unescape(angled || plain));
  }
  return [...text.matchAll(IMAGE)].map(([, alt, angled, plain, label, attributes]) => {
    if (attributes !== undefined) {
      const src = SRC.exec(attributes);
      return src && (src[1] ?? src[2] ?? src[3]);
    }
    const target = angled || plain;
    return target ? unescape(target) : definitions.get(labelKey(label || alt));
  }).filter(Boolean).map((target) => target.trim().replace(/&amp;/gi, '&'));
}

function decode(text) {
  try { return decodeURIComponent(text); } catch { return text; }
}

const encodePath = (path) => path.split('/').map(encodeURIComponent).join('/');

// null when a name cannot be encoded, such as one cut in the middle of an emoji.
function rawUrl(fullName, ref, path) {
  try {
    return `https://${RAW_HOST}/${fullName}/${encodePath(ref)}/${encodePath(path)}`;
  } catch {
    return null;
  }
}

// -> path from the repository root, or null when it would leave the repository.
function resolvePath(target, readmePath) {
  const path = decode(target.replace(/[?#].*$/s, ''));
  if (!path) return null;
  const parts = path.startsWith('/') ? [] : readmePath.split('/').slice(0, -1);
  for (const part of path.split('/')) {
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/') || null;
}

function isBadge({ hostname, pathname }) {
  return hostname === 'img.shields.io' || hostname === 'badge.fury.io'
    || (hostname === 'github.com' && /^\/[^/]+\/[^/]+\/(actions\/)?workflows\//.test(pathname));
}

function toImageUrl(target, { readmePath, fullName, ref }) {
  let address = target;
  if (!/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target)) {
    const path = resolvePath(target, readmePath);
    if (!path) return null;
    address = rawUrl(fullName, ref, path);
    if (!address) return null;
  }
  let url;
  try { url = new URL(address, 'https://github.com'); } catch { return null; }
  if (!/^https?:$/.test(url.protocol) || isBadge(url)) return null;
  // Also covers /badge.svg on any host.
  if (/\.svg$/i.test(decode(url.pathname))) return null;
  const file = url.hostname === 'github.com' && /^\/([^/]+\/[^/]+)\/(?:blob|raw)\/(.+)$/.exec(url.pathname);
  return file ? `https://${RAW_HOST}/${file[1]}/${file[2]}` : url.href;
}

function readmeImageUrls({ text, readmePath, fullName, ref }) {
  const found = imageTargets(String(text || '').slice(0, MAX_README))
    .map((target) => toImageUrl(target, { readmePath, fullName, ref }));
  return [...new Set(found.filter(Boolean))];
}

/* ---------- folders ---------- */

const FOLDERS = ['screenshots', 'images', 'docs', 'assets', 'media'];
const IGNORED = new Set([
  'node_modules', 'bower_components', 'vendor', 'vendored', 'third_party', 'third-party', 'external', 'pods',
  'site-packages', 'venv', '.venv', 'dist', 'build', 'out', 'target', 'coverage', '.next', '.nuxt', '.git',
  'test', 'tests', '__tests__', 'spec', 'testdata', '__snapshots__', 'fixtures', '__fixtures__',
]);

function folderImagePaths(files) {
  const ranked = [];
  for (const { path, size } of files) {
    const folders = path.toLowerCase().split('/');
    const name = folders.pop();
    if (!/\.(png|jpe?g|gif|webp)$/.test(name) || size > MAX_BYTES) continue;
    if (folders.some((folder) => IGNORED.has(folder))) continue;
    // A name with "screenshot" comes first in any folder, then FOLDERS in order. Icon
    // folders come last: they can hold more files than there are attempts.
    const isShot = name.includes('screenshot');
    const folderRank = FOLDERS.findIndex((folder) => folders.includes(folder));
    if (!isShot && folderRank < 0) continue;
    const isIcon = folders.some((folder) => folder === 'icon' || folder === 'icons');
    ranked.push({ path, rank: isIcon ? FOLDERS.length : isShot ? -1 : folderRank });
  }
  return ranked.sort((a, b) => a.rank - b.rank).map(({ path }) => path);
}

/* ---------- roles ---------- */

// -> addresses for a project's `image` and `gallery`; '' where nothing fits.
function pickRoles(images) {
  const wide = images.filter(({ width }) => width >= WIDE);
  const gallery = wide.find(({ width, height }) => width > height) || wide[0];
  const logo = images.find(({ name, width, height }) => /logo|icon/i.test(name)
    && Math.max(width, height) <= 1.25 * Math.min(width, height));
  const [largest] = [...images].sort((a, b) => b.width * b.height - a.width * a.height);
  const image = logo || gallery || largest;
  return { image: image ? image.url : '', gallery: gallery ? gallery.url : '' };
}

/* ---------- download ---------- */

// Paths are matched whole and without `%`, so an encoded `..` or `/` never passes.
// The second shape is the older one, /<owner>/<repo>/assets/<number>/<uuid>.
const ATTACHMENT_PATHS = [
  /^\/user-attachments\/assets\/[\w-]+$/,
  /^\/[\w-]+\/[\w.-]+\/assets\/\d+\/[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i,
];
const isAttachment = (url) => url.hostname === 'github.com' && ATTACHMENT_PATHS.some((path) => path.test(url.pathname));

// `from` is the address that redirected here, if any.
function isAllowed(url, from) {
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  if (url.hostname === ATTACHMENT_BUCKET) return !!from && isAttachment(from);
  return IMAGE_HOSTS.has(url.hostname) || isAttachment(url);
}

async function readBody(res) {
  if (Number(res.headers.get('content-length')) > MAX_BYTES) throw new Error('too large');
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) { // leaving the loop early cancels the download
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error('too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function download(fetchImpl, address, timeoutMs) {
  const signal = AbortSignal.timeout(timeoutMs);
  let url = new URL(address);
  let from = null;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    if (!isAllowed(url, from)) throw new Error('address not allowed');
    const res = await fetchImpl(url.href, {
      redirect: 'manual', signal, headers: { Accept: 'image/*', 'User-Agent': 'portfolio-automation' },
    });
    try {
      if (res.status === 200) return await readBody(res);
      const location = [301, 302, 303, 307, 308].includes(res.status) && res.headers.get('location');
      if (!location) throw new Error(`status ${res.status}`);
      from = url;
      url = new URL(location, url);
    } finally {
      // Frees the connection when the body was not read to its end.
      if (res.body && !res.bodyUsed) await res.body.cancel().catch(() => {});
    }
  }
  throw new Error('too many redirects');
}

// -> { mime, ext, width, height }, or throws when this is not a usable image.
function inspect(buffer) {
  const kind = sniffImage(buffer);
  if (!kind) throw new Error('not an image');
  const { type, width, height, orientation } = imageSize(buffer);
  if (type !== kind.ext || !(width > 0 && height > 0)) throw new Error('not a usable image');
  // From 5 up the photo is stored on its side, and browsers turn it.
  return orientation >= 5 ? { ...kind, width: height, height: width } : { ...kind, width, height };
}

/* ---------- storage ---------- */

const storageUrl = (bucket, path) => `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media`;

function logFailure(what, error) {
  console.warn(`[automation/images] ${what} failed`, (error && error.code) || '');
}

async function store(bucket, itemId, buffer, { mime, ext }) {
  const path = `${PREFIX}${itemId}/${crypto.randomBytes(12).toString('hex')}.${ext}`;
  await bucket.file(path).save(buffer, {
    contentType: mime,
    resumable: false,
    metadata: { cacheControl: 'public, max-age=31536000' },
  });
  return { url: storageUrl(bucket, path), path };
}

// -> as inspect, for a model's answer: only PNG, JPEG or WebP of a sensible size
function inspectGenerated(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX_BYTES) throw new Error('not a usable image');
  const kind = inspect(buffer);
  if (kind.ext === 'gif') throw new Error('not a usable image');
  return kind;
}

// `kind` is from inspectGenerated. -> an entry for the item's `images`
async function storeGenerated({ bucket, itemId, buffer, kind }) {
  const { ext, width, height } = kind;
  return { ...await store(bucket, itemId, buffer, kind), name: `generated.${ext}`, width, height, source: 'generated' };
}

// Without a file list the README images still count. A refused sign-in or a rate limit
// goes to the caller, which has to stop; nothing has been stored by then.
async function listFiles(client, fullName, ref) {
  try {
    return await client.listFiles(fullName, ref);
  } catch (error) {
    if (['github-auth', 'github-rate-limit'].includes(error.code)) throw error;
    logFailure('listing the files', error);
    return [];
  }
}

// README images first. Folder images are added when no README image is wide enough for
// the gallery. Images that cannot be used are skipped. `files` is what client.listFiles
// returned; leave it out and the list is fetched only if needed. Nothing is fetched after
// `deadline` (milliseconds since 1970); what was found by then is stored and returned.
async function collectImages({
  client, repo, readme, files, itemId, max = 6, fetchImpl, bucket,
  timeoutMs = TIMEOUT_MS, maxHeldBytes = MAX_HELD, deadline = Date.now() + TOTAL_MS,
}) {
  if (typeof itemId !== 'string' || !/^[\w-]+$/.test(itemId)) throw new Error('not a valid item ID');
  const endsAt = Math.floor(deadline); // AbortSignal.timeout refuses fractions
  const { fullName, defaultBranch: ref } = repo;
  const seen = new Set(); // content hashes
  let held = 0;
  // Too narrow for the gallery. These must not crowd out better images.
  const isMinor = ({ width }) => width < WIDE;

  // Downloads until `max` images that are not minor are found, plus at most `max` minor ones.
  async function find(addresses, source) {
    let minor = 0;
    const found = [];
    // Stalled README links leave the folders some time.
    const stopAt = Math.min(endsAt, Date.now() + 3 * timeoutMs);
    const candidates = addresses.filter((address) => isAllowed(new URL(address))).slice(0, MAX_ATTEMPTS);
    for (const address of candidates) {
      if (found.length - minor >= max || Date.now() >= stopAt) break;
      try {
        const buffer = await download(fetchImpl, address, Math.min(timeoutMs, stopAt - Date.now() + 1));
        const name = decode(new URL(address).pathname).split('/').pop();
        const image = { ...inspect(buffer), buffer, name, source };
        const hash = crypto.createHash('sha256').update(buffer).digest('hex');
        if (seen.has(hash) || held + buffer.length > maxHeldBytes) continue;
        if (isMinor(image)) {
          if (minor >= max) continue;
          minor += 1;
        }
        seen.add(hash);
        held += buffer.length;
        found.push(image);
      } catch {
        // A dead link or something that is not an image is expected.
      }
    }
    return found;
  }

  const found = readme
    ? await find(readmeImageUrls({ text: readme.text, readmePath: readme.path, fullName, ref }), 'readme')
    : [];
  if (found.every(isMinor) && Date.now() < endsAt) {
    const listed = files || await listFiles(client, fullName, ref);
    const addresses = folderImagePaths(listed).map((path) => rawUrl(fullName, ref, path)).filter(Boolean);
    found.push(...await find(addresses, 'folder'));
  }

  // The others are sure of half the places, or as many as they can fill.
  const others = found.filter((image) => !isMinor(image)).length;
  let minorLeft = max - Math.min(others, Math.ceil(max / 2));
  const chosen = found.filter((image) => {
    if (!isMinor(image)) return true;
    minorLeft -= 1;
    return minorLeft >= 0;
  }).slice(0, max);

  const images = [];
  for (const image of chosen) {
    const { name, width, height, source } = image;
    try {
      images.push({ ...await store(bucket, itemId, image.buffer, image), name, width, height, source });
    } catch (error) {
      logFailure('saving an image', error);
    }
  }
  return images;
}

// Deletes review copies whose address is not in `keepUrls`. Failures are logged, not thrown.
async function deleteImages({ bucket, images, keepUrls }) {
  const keep = new Set(keepUrls || []);
  const paths = (images || [])
    .filter((image) => image && typeof image.path === 'string' && /^public\/review\/[\w-]+\/[\w-]+\.\w+$/.test(image.path))
    .filter(({ url, path }) => !keep.has(url) && !keep.has(storageUrl(bucket, path)))
    .map(({ path }) => path);
  await Promise.all(paths.map(async (path) => {
    try {
      await bucket.file(path).delete({ ignoreNotFound: true });
    } catch (error) {
      logFailure('deleting an image', error);
    }
  }));
}

module.exports = { readmeImageUrls, folderImagePaths, pickRoles, collectImages, inspectGenerated, storeGenerated, deleteImages };
