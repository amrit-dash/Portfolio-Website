// What the owner may type into a review item. Pure: no Firebase, no network.

const { isDeepStrictEqual } = require('node:util');

const MAX = {
  title: 120, cat: 120, type: 20, desc: 3000, tag: 60, tags: 30, links: 12, label: 60, href: 2000, image: 2000, roleLine: 300, prompt: 1000,
};
const FIELDS = ['title', 'cat', 'type', 'image', 'gallery', 'desc', 'tags', 'skills', 'links'];
// Control characters and the ones that reverse text direction. Line breaks stay.
const HIDDEN = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g;

// Every reader returns the value to store, or undefined when it is not acceptable.
function readText(value, max) {
  if (typeof value !== 'string' || value.length > max) return undefined;
  return value.toWellFormed().replace(HIDDEN, '');
}

// Reads every entry, and fails as a whole when one entry fails.
function readList(value, max, readEntry) {
  if (!Array.isArray(value) || value.length > max) return undefined;
  const entries = value.map(readEntry);
  return entries.includes(undefined) ? undefined : entries;
}

function readTags(value) {
  const tags = readList(value, MAX.tags, (tag) => readText(tag, MAX.tag));
  return tags && [...new Set(tags.map((tag) => tag.trim()).filter(Boolean))];
}

function readLink(link) {
  if (!link || typeof link !== 'object') return undefined;
  const label = (readText(link.label, MAX.label) || '').trim();
  const href = (readText(link.href, MAX.href) || '').trim();
  if (link.label === '' && link.href === '') return null; // a row not filled in yet
  if (!label || !/^https?:\/\//i.test(href) || !URL.canParse(href)) return undefined;
  const { username, password } = new URL(href);
  return username || password ? undefined : { label, href };
}

function readLinks(value) {
  const links = readList(value, MAX.links, readLink);
  return links && links.filter(Boolean);
}

// The object a Storage address points to when it is in this bucket, else null.
function storagePath(text, bucketName) {
  // An address a browser would rewrite, such as one with `..`, could end in another bucket.
  if (!URL.canParse(text) || new URL(text).href !== text) return null;
  const start = [
    `https://firebasestorage.googleapis.com/v0/b/${bucketName}/o/`,
    `https://storage.googleapis.com/${bucketName}/`,
  ].find((prefix) => text.startsWith(prefix));
  if (!start) return null;
  try {
    return decodeURIComponent(text.slice(start.length).split(/[?#]/)[0]);
  } catch {
    return null;
  }
}

// A picture of this item, a file of the site itself, or an upload in our own Storage.
// Pictures of other items are refused, because they are deleted with their item.
function readImage(value, { item, bucketName }) {
  if (typeof value !== 'string' || value.length > MAX.image) return undefined;
  if (value === '' || item.images.some(({ url }) => url === value)) return value;
  if (/^assets\/(?:[\w-]+\/)*[\w-][\w.-]*\.(?:svg|png|jpe?g|webp|gif|avif)$/i.test(value)) return value;
  const path = storagePath(value, bucketName);
  return path && path.startsWith('public/') && !path.startsWith('public/review/') ? value : undefined;
}

function readField(field, value, { item, bucketName, skills }) {
  switch (field) {
    case 'type': return readText(value, MAX.type) || undefined;
    case 'image':
    case 'gallery': return readImage(value, { item, bucketName });
    case 'tags': return readTags(value);
    case 'skills': {
      // A skill the project has already may no longer be offered.
      const known = new Set([...skills, ...(item.proposal.skills || [])]);
      const chosen = readList(value, known.size, (skill) => (known.has(skill) ? skill : undefined));
      return chosen && [...new Set(chosen)];
    }
    case 'links': return readLinks(value);
    default: return readText(value, MAX[field]);
  }
}

// `edits` may be the whole proposal or a part of it. A value that is stored already is
// always fine; anything else has to be a field the owner can edit, with a valid value.
// `id` is ignored: a new project gets one from its title when it is approved.
// -> { proposal, invalid: field names }
function applyEdits({ item, edits, bucketName, skills }) {
  const { proposal: stored, current } = item;
  const proposal = { ...stored };
  const invalid = [];
  for (const [field, value] of Object.entries(edits)) {
    const isSame = (project) => !!project && Object.hasOwn(project, field) && isDeepStrictEqual(project[field], value);
    if (field === 'id' || isSame(stored)) continue;
    const accepted = FIELDS.includes(field)
      ? isSame(current) ? value : readField(field, value, { item, bucketName, skills })
      : undefined;
    if (accepted === undefined) invalid.push(field);
    else proposal[field] = accepted;
  }
  return { proposal, invalid };
}

// -> the fields to accept from an update, or undefined
function readAcceptFields(value, item) {
  const fields = readList(value, 20, (field) => (FIELDS.includes(field) ? field : undefined));
  return fields && (item.kind === 'update' || !fields.length) ? [...new Set(fields)] : undefined;
}

const readRoleLine = (value) => readText(value, MAX.roleLine);

// What to draw, on one line. '' when the owner wrote nothing visible.
function readPrompt(value) {
  if (typeof value !== 'string') return value == null ? '' : undefined;
  const text = value.toWellFormed().replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, ' ').replace(HIDDEN, '').trim();
  return text.length <= MAX.prompt ? text : undefined;
}

module.exports = { FIELDS, applyEdits, readAcceptFields, readRoleLine, readPrompt };
