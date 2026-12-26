// Finds a repository's screenshots and logo, copies them into Storage, deletes them.
// README text comes from strangers, so every address is checked against GitHub's own
// image hosts before each request, redirects included. No GitHub token is sent.

const crypto = require('crypto');
const { imageSize } = require('image-size');
const { sniffImage } = require('../agent/multimodal');

const PREFIX = 'public/review/';
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const MAX_IMAGES = 8; // offered per repository
const MAX_ATTEMPTS = 20; // addresses tried per source (README, folders)
const LOGO_ATTEMPTS = 4; // of the folder attempts
const MAX_LOGOS = 2; // taken from folders
const MAX_HELD = 64 * 1024 * 1024; // bytes kept in memory before storing
const TIMEOUT_MS = 15000; // one download, redirects and body included
const TOTAL_MS = 60000; // all downloads for one repository
const WIDE = 400; // pixels; anything narrower is only good as a thumbnail
const LOGO_SIDE = 128; // pixels; anything smaller is a favicon or an interface icon
const MAX_README = 300000; // characters searched for images

// What is sent to the model. With base64 on top, 12 MB fits in the smallest documented
// request limit (Gemini, 20 MB). Claude refuses sides over 8000 pixels. Gemini takes no GIF
// and OpenAI no animated one, so none is sent.
const MAX_SENT_EACH = 4 * 1024 * 1024;
const MAX_SENT = 12 * 1024 * 1024;
const MAX_SENT_SIDE = 8000;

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
const ALT_ATTRIBUTE = /(?:^|["'\s])alt\s{0,20}=\s{0,20}(?:"([^"]*)"|'([^']*)'|([^\s"']+))/i;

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

function attribute(attributes, pattern) {
  const found = pattern.exec(attributes);
  return found ? found[1] ?? found[2] ?? found[3] : '';
}

// -> [{ target, alt }]
function imageTargets(readme) {
  const text = visibleText(readme);
  const definitions = new Map();
  for (const [, label, angled, plain] of text.matchAll(DEFINITION)) {
    const key = labelKey(label);
    if (!definitions.has(key)) definitions.set(key, unescape(angled || plain));
  }
  return [...text.matchAll(IMAGE)].map(([, alt, angled, plain, label, attributes]) => {
    if (attributes !== undefined) return { target: attribute(attributes, SRC), alt: attribute(attributes, ALT_ATTRIBUTE) };
    const target = angled || plain;
    return { target: target ? unescape(target) : definitions.get(labelKey(label || alt)), alt };
  }).filter(({ target }) => target).map(({ target, alt }) => ({ target: target.trim().replace(/&amp;/gi, '&'), alt }));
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

// -> [{ address, alt }], each address once
function readmeImages({ text, readmePath, fullName, ref }) {
  const found = new Map();
  for (const { target, alt } of imageTargets(String(text || '').slice(0, MAX_README))) {
    const address = toImageUrl(target, { readmePath, fullName, ref });
    if (address && !found.has(address)) found.set(address, { address, alt });
  }
  return [...found.values()];
}

const readmeImageUrls = (readme) => readmeImages(readme).map(({ address }) => address);

/* ---------- folders ---------- */

const FOLDERS = ['screenshots', 'images', 'docs', 'assets', 'media']; // `img` counts as images
const IGNORED = new Set([
  'node_modules', 'bower_components', 'vendor', 'vendored', 'third_party', 'third-party', 'external', 'pods',
  'site-packages', 'venv', '.venv', 'dist', 'build', 'out', 'target', 'coverage', '.next', '.nuxt', '.git',
  'test', 'tests', '__tests__', 'spec', 'testdata', '__snapshots__', 'fixtures', '__fixtures__',
]);

const LOGO_NAME = /logo|icon|launcher|android-chrome/i;
const SHOT_NAME = /banner|cover|og-image|opengraph|social-preview|hero|thumbnail/;
const NOT_A_LOGO = /[-_](?:foreground|background|monochrome)\b/; // parts of an icon
const SMALL_LAUNCHER = /(?:^|\/)(?:drawable|mipmap)[^/]*\/[^/]*launcher[^/]*$/; // an Android app's own icon
const MAIN_ICON = /^(?:app[-_]?)?icon$/;

// The lowest rank is tried first. Icon folders come last: they can hold more files than
// there are attempts. undefined when neither the name nor a folder says anything.
function shotRank(name, folders, inIconFolder) {
  const isShot = name.includes('screenshot');
  const folder = FOLDERS.findIndex((one) => folders.includes(one));
  const inShots = folders.some((one) => one.includes('screenshot'));
  if (!isShot && !inShots && folder < 0 && !SHOT_NAME.test(name)) return undefined;
  if (inIconFolder) return 9;
  if (isShot) return 0;
  if (inShots) return 1;
  return SHOT_NAME.test(name) ? 2 : 2 + folder;
}

// Digits are bounded, so a long run of them is read quickly.
const SQUARE = /(?<!\d)(\d{1,5}(?:\.\d{1,2})?)x\d{1,5}(?:\.\d{1,2})?(?:@(\d)x?)?/; // 512x512, 83.5x83.5@2x
const SIZE_IN_NAME = /[-_@.]?(?<!\d)\d{1,5}(?!\d)(?:x\d{1,5}(?!\d))?x?/g;
const SIZE_IN_FOLDER = /(?<!\d)\d{1,5}x\d{1,5}(?:@\d{1,2}x?)?/g;
const DENSITY = /-(ldpi|mdpi|hdpi|xhdpi|xxhdpi|xxxhdpi)\b/;
const SCALE = { ldpi: 0.75, mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

function densityOf(path) {
  const density = DENSITY.exec(path);
  return density ? SCALE[density[1]] : 0;
}

// The width that a path promises, or 0 when it says nothing.
function promisedWidth(path) {
  const name = path.split('/').pop();
  const square = SQUARE.exec(name) || SQUARE.exec(path);
  if (square) return square[1] * (square[2] || 1);
  const numbers = (name.match(/(?<!\d)\d{2,4}(?!\d)/g) || []).map(Number).filter((n) => n >= 16);
  if (numbers.length) return Math.max(...numbers);
  if (name.includes('playstore')) return 512; // the sizes Android and Apple ask for
  if (name.includes('apple-touch')) return 180;
  return /mipmap|launcher/.test(path) ? 48 * densityOf(path) : 0;
}

// The same for all sizes of one icon, whether the size is in the name or in a folder.
const setKey = (path) => path.split('/').map((part, i, parts) => (i === parts.length - 1
  ? part.replace(SIZE_IN_NAME, '') : part.replace(SIZE_IN_FOLDER, '').replace(DENSITY, ''))).join('/');

function largestOfEachSet(logos) {
  const sets = new Map();
  for (const logo of logos) {
    const key = setKey(logo.path.toLowerCase());
    const best = sets.get(key);
    // The first of these that both have and that differs decides.
    const by = best && ['pixels', 'density', 'size'].find((one) => best[one] && logo[one] && best[one] !== logo[one]);
    if (!best || (by && logo[by] > best[by])) sets.set(key, logo);
  }
  return [...sets.values()];
}

const SERVICES = / (google|face ?book|git ?hub|firebase|flutter|twitter|stripe|pay ?pal|whats ?app|linked ?in) /;
// Not apple-touch-icon and the like, which are the project's own.
const APPLE = /^(?=.* (?:logo|sign ?in) ).* (apple) /;

// Whether a file is named after a well-known service, as for a sign-in button. Not when the
// repository is: then it may be about that service.
function isServiceLogo(name, repoName = '') {
  const words = name.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/);
  const text = ` ${words.join(' ')} `;
  const found = SERVICES.exec(text) || APPLE.exec(text);
  return !!found && !repoName.toLowerCase().replace(/[^a-z]/g, '').includes(found[1].replace(/ /g, ''));
}

// `path` is in lower case. The lowest rank is tried first.
function logoRank(path, pixels, inIconFolder) {
  const name = path.split('/').pop();
  const isSmall = pixels > 0 && pixels < LOGO_SIDE;
  if (name.includes('logo') && !inIconFolder && !isSmall) return 0;
  if (pixels >= LOGO_SIDE || (MAIN_ICON.test(name.split('.')[0]) && !isSmall)) return 1;
  if (SMALL_LAUNCHER.test(path)) return 1.9; // of an old app; the other drawables are interface icons
  if (name.includes('favicon')) return 3;
  if (isSmall) return 4;
  return inIconFolder ? 5 : 2;
}

// -> { logos, shots }: paths of images that could be a logo and of the others, best first
function folderImagePaths(files, repoName) {
  // A Flutter app often keeps the icons of the template for the web and the Mac.
  const isFlutter = files.some(({ path }) => /(?:^|\/)pubspec\.yaml$/.test(path));
  const logos = [];
  const shots = [];
  for (const { path, size } of files) {
    const lower = path.toLowerCase();
    const folders = lower.split('/').map((folder) => (folder === 'img' ? 'images' : folder));
    const name = folders.pop();
    if (!/\.(png|jpe?g|gif|webp)$/.test(name) || size > MAX_BYTES) continue;
    if (folders.some((folder) => IGNORED.has(folder))) continue;
    const inIconFolder = folders.some((folder) => folder === 'icon' || folder === 'icons');
    const isAppIcon = folders.some((folder) => folder.endsWith('.appiconset')); // of any name, such as 1024.png
    if (isAppIcon || (LOGO_NAME.test(name) && !name.includes('screenshot') && !SHOT_NAME.test(name))) {
      if (NOT_A_LOGO.test(name)) continue;
      const pixels = promisedWidth(lower);
      let rank = logoRank(lower, pixels, inIconFolder);
      if (name.includes('maskable')) rank = 10; // cut for a mask, so only without a better one
      else if (isServiceLogo(path.split('/').pop(), repoName)) rank = 9;
      else if (rank === 1 && isFlutter && folders.some((folder) => folder === 'web' || folder === 'macos')) rank = 1.5;
      logos.push({ path, size, pixels, rank, density: densityOf(lower), depth: folders.length });
    } else {
      const rank = shotRank(name, folders, inIconFolder);
      if (rank !== undefined) shots.push({ path, rank });
    }
  }
  const paths = (list) => list.map(({ path }) => path);
  return {
    // The project's own logo is mostly near the root, with a short name. Among app icons
    // at the same depth, one without a size is mostly the original, then the largest is best.
    logos: paths(largestOfEachSet(logos).sort((a, b) => a.rank - b.rank || a.depth - b.depth
      || (a.rank === 1 ? (b.pixels || Infinity) - (a.pixels || Infinity) || 0 : 0) || a.path.length - b.path.length)),
    shots: paths(shots.sort((a, b) => a.rank - b.rank)),
  };
}

/* ---------- roles ---------- */

// iOS icon sets can use the size as the only name.
const isNamedBySize = (name, width) => /^\d{3,4}\.\w+$/.test(name) && parseInt(name, 10) === width;

const isLogo = ({ name, width, height }) => (LOGO_NAME.test(name) || isNamedBySize(name, width))
  && Math.min(width, height) >= LOGO_SIDE && Math.max(width, height) <= 1.25 * Math.min(width, height);

// -> addresses for a project's `image` and `gallery`; '' where nothing fits.
function pickRoles(images) {
  const wide = images.filter(({ width }) => width >= WIDE);
  const gallery = wide.find(({ width, height }) => width > height) || wide[0];
  const [largest] = [...images].sort((a, b) => b.width * b.height - a.width * a.height);
  const image = images.find((one) => isLogo(one) && !isServiceLogo(one.name)) || gallery || largest;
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

// -> the images that are sent to the model. The first wide screenshot and the first logo
// are sure of room, then the others follow in order.
function sendable(images) {
  const usable = images.filter(({ ext, width, height, buffer }) => ext !== 'gif'
    && buffer.length <= MAX_SENT_EACH && Math.max(width, height) <= MAX_SENT_SIDE);
  const screenshot = usable.find((image) => image.width >= WIDE && image.width > image.height && !isLogo(image));
  const first = [screenshot, usable.find(isLogo)].filter(Boolean);
  let total = 0;
  return new Set([...new Set([...first, ...usable])].filter(({ buffer }) => {
    if (total + buffer.length > MAX_SENT) return false;
    total += buffer.length;
    return true;
  }));
}

// At most `max` images, and never more than MAX_IMAGES: README images first, then a place
// for a logo from the folders, then other folder images. Images that cannot be used are skipped. `files` is what
// client.listFiles returned; leave it out and the list is fetched. Nothing is fetched after
// `deadline` (milliseconds since 1970); what was found by then is stored and returned.
// -> { images, candidates }: `images` is for the review item. `candidates` are the same
// images for the model, with `alt` (README text or '') and `picture`: { mime, data } in
// base64, or null when the image is not to be sent.
async function collectImages({
  client, repo, readme, files, itemId, max: wanted = MAX_IMAGES, fetchImpl, bucket,
  timeoutMs = TIMEOUT_MS, maxHeldBytes = MAX_HELD, deadline = Date.now() + TOTAL_MS,
}) {
  if (typeof itemId !== 'string' || !/^[\w-]+$/.test(itemId)) throw new Error('not a valid item ID');
  const max = Math.min(wanted, MAX_IMAGES);
  if (max < 1) return { images: [], candidates: [] };
  const endsAt = Math.floor(deadline); // AbortSignal.timeout refuses fractions
  const { fullName, defaultBranch: ref } = repo;
  const repoName = fullName.split('/').pop();
  const seen = new Set(); // content hashes
  const tried = new Set(); // addresses
  let held = 0;
  // Too narrow for the gallery. These must not crowd out better images.
  const isMinor = ({ width }) => width < WIDE;

  // Downloads until `wide` images that are not minor are found, plus at most `max` minor
  // ones, or `wantedLogos` logos.
  async function find(listed, source, {
    wide = max, wantedLogos = Infinity, attempts = MAX_ATTEMPTS, heldLimit = maxHeldBytes, stopAfter = 3 * timeoutMs,
  } = {}) {
    let minor = 0;
    const found = [];
    // Stalled links leave the next source some time.
    const stopAt = Math.min(endsAt, Date.now() + stopAfter);
    const usable = listed.filter(({ address }) => !tried.has(address) && isAllowed(new URL(address))).slice(0, attempts);
    for (const { address, alt } of usable) {
      if (found.length - minor >= wide || found.filter(isLogo).length >= wantedLogos || Date.now() >= stopAt) break;
      tried.add(address);
      try {
        const buffer = await download(fetchImpl, address, Math.min(timeoutMs, stopAt - Date.now() + 1));
        const name = decode(new URL(address).pathname).split('/').pop();
        const image = { ...inspect(buffer), buffer, name, source, alt };
        const hash = crypto.createHash('sha256').update(buffer).digest('hex');
        if (seen.has(hash) || held + buffer.length > heldLimit) continue;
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

  // The README leaves memory for a logo.
  const found = readme
    ? await find(readmeImages({ text: readme.text, readmePath: readme.path, fullName, ref }), 'readme', { heldLimit: maxHeldBytes * 7 / 8 })
    : [];
  let logos = [];
  if (Date.now() < endsAt) {
    const { logos: logoPaths, shots } = folderImagePaths(files || await listFiles(client, fullName, ref), repoName);
    const addresses = (paths) => paths.map((path) => ({ address: rawUrl(fullName, ref, path), alt: '' })).filter(({ address }) => address);
    logos = await find(addresses(logoPaths), 'folder', { wantedLogos: MAX_LOGOS, attempts: LOGO_ATTEMPTS, stopAfter: timeoutMs });
    const wide = max - found.filter((image) => !isMinor(image)).length;
    found.push(...logos, ...await find(addresses(shots), 'folder', { wide, attempts: MAX_ATTEMPTS - LOGO_ATTEMPTS }));
  }

  // One logo is sure of a place, unless `max` is 1; a wordmark counts when there is no other.
  // Of the other places, images that are not minor are sure of half, or as many as they can
  // fill. Tiny icons only get what is left over.
  const isOwn = ({ name }) => !isServiceLogo(name, repoName);
  const isTiny = ({ width, height }) => Math.max(width, height) < LOGO_SIDE;
  const logo = max > 1 && ([...logos, ...found].find((image) => isLogo(image) && isOwn(image))
    || logos.find((image) => image.width >= LOGO_SIDE && isOwn(image)));
  const others = found.filter((image) => image !== logo);
  const places = logo ? max - 1 : max;
  let minorLeft = places - Math.min(others.filter((image) => !isMinor(image)).length, Math.ceil(places / 2));
  const better = others.filter((image) => {
    if (isTiny(image)) return false;
    if (!isMinor(image)) return true;
    minorLeft -= 1;
    return minorLeft >= 0;
  });
  const chosen = new Set([...better, ...others.filter(isTiny)].slice(0, places));

  const stored = [];
  for (const image of found.filter((one) => one === logo || chosen.has(one))) {
    try {
      stored.push({ ...image, ...await store(bucket, itemId, image.buffer, image) });
    } catch (error) {
      logFailure('saving an image', error);
    }
  }
  const sent = sendable(stored);
  return {
    images: stored.map(({ url, path, name, width, height, source }) => ({ url, path, name, width, height, source })),
    candidates: stored.map((image) => {
      const { url, name, width, height, source, alt, mime, buffer } = image;
      return { url, name, width, height, source, alt, picture: sent.has(image) ? { mime, data: buffer.toString('base64') } : null };
    }),
  };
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

module.exports = { readmeImageUrls, folderImagePaths, pickRoles, collectImages, deleteImages };
