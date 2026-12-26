const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  readmeImageUrls, folderImagePaths, pickRoles, collectImages, deleteImages,
} = require('../../functions/automation/repo-images');
const { draftProject } = require('../../functions/automation/drafter');

const RAW = 'https://raw.githubusercontent.com/octo/demo/main';
const ATTACHMENT = 'https://github.com/user-attachments/assets/fe853809-ba8b-400b-83ab-a9a0da25be8a';
const OLD_ATTACHMENT = 'https://github.com/octo/my.demo/assets/3325447/0d0b44e2-8f4a-4e99-9b52-a5c1c741c8f7';
const S3 = 'https://github-production-user-asset-6210df.s3.amazonaws.com';
const REPO = { fullName: 'octo/demo', defaultBranch: 'main' };
const urls = (text, over) => readmeImageUrls({ text, readmePath: 'README.md', fullName: 'octo/demo', ref: 'main', ...over });

/* ---------- fakes ---------- */

// `extra` makes otherwise identical images different files.
function png(width = 800, height = 500, extra = '') {
  const b = Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(b);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return Buffer.concat([b, Buffer.from(extra)]);
}

function jpeg(width, height, orientation) {
  // APP1 block holding one little-endian EXIF entry: the orientation, at byte 28.
  const exif = Buffer.from('ffe1002245786966000049492a0008000000010012010300010000000000000000000000', 'hex');
  exif.writeUInt16LE(orientation, 28);
  const frame = Buffer.from('ffc0001108000000000301220002110103110100000000000000', 'hex');
  frame.writeUInt16BE(height, 5);
  frame.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from('ffd8', 'hex'), exif, frame]);
}

const redirect = (location) => () => new Response('', { status: 302, headers: location ? { location } : {} });

// `routes` maps a URL without its query to a body, a status or a function of (url, init).
function web(routes) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const route = routes[url.split('?')[0]];
    if (typeof route === 'function') return route(url, init);
    if (Buffer.isBuffer(route) || typeof route === 'string') return new Response(route);
    return new Response('nope', { status: route || 404 });
  };
  return { fetchImpl, calls, asked: () => calls.map((c) => c.url) };
}

function fakeBucket({ failSave = () => false, failDelete = () => false } = {}) {
  const saved = [];
  const deleted = [];
  return {
    name: 'demo.appspot.com',
    saved,
    deleted,
    file: (path) => ({
      save: async (buffer, options) => {
        if (failSave(saved.length)) throw new Error('save');
        saved.push({ path, buffer, options });
      },
      delete: async () => {
        if (failDelete(path)) throw new Error('delete');
        deleted.push(path);
      },
    }),
  };
}

async function collect({ readme = '', routes = {}, files = [], bucket = fakeBucket(), ...rest }) {
  const net = web(routes);
  const { images, candidates } = await collectImages({
    repo: REPO, itemId: 'repo_42', max: 6, bucket, files, fetchImpl: net.fetchImpl,
    readme: readme === null ? null : { path: 'README.md', text: readme },
    ...rest,
  });
  return { images, candidates, bucket, ...net, names: images.map((i) => i.name) };
}

async function quietly(t, run) {
  const warn = t.mock.method(console, 'warn', () => {});
  const result = await run();
  return { result, warnings: warn.mock.calls.map((c) => c.arguments.join(' ')) };
}

/* ---------- README links ---------- */

test('finds inline, reference and HTML images in document order', () => {
  const text = [
    '# Demo',
    '<p align="center"><img width="200" alt="a > b" data-src="no.png" SRC=\'one.png\' /></p>',
    '![two](two.png "Title")',
    '![Three][shot]',
    '[![four [x]](<four and more.png>)](https://example.com)',
    '![five][]',
    '![six]',
    '![missing][nowhere]',
    '<img src=seven.png>',
    '![eight](shots/a_(1).png)',
    '![again](two.png)',
    '',
    '[shot]: three.png "Title"',
    '[FIVE]: <five.png>',
    '[six]: six.png',
  ].join('\n');
  assert.deepEqual(urls(text), [
    'one.png', 'two.png', 'three.png', 'four%20and%20more.png', 'five.png', 'six.png', 'seven.png', 'shots/a_(1).png',
  ].map((p) => `${RAW}/${p}`));
});

test('ignores images inside code and HTML comments', () => {
  const text = '```md\n![a](a.png)\n```\n~~~\n![b](b.png)\n~~~\n`![c](c.png)`\n<!-- ![d](d.png)\n<img src="e.png"> -->\n![ok](ok.png)';
  assert.deepEqual(urls(text), [`${RAW}/ok.png`]);
});

test('code fences are found in files with Windows line endings', () => {
  assert.deepEqual(urls('```md\r\n![a](a.png)\r\n```\r\n![ok](ok.png)\r\n![r][s]\r\n\r\n[s]: s.png\r\n'), [`${RAW}/ok.png`, `${RAW}/s.png`]);
});

test('a long code fence line with an odd line break is read quickly', () => {
  const started = Date.now();
  for (const mark of ['`', '~']) {
    for (const end of ['\u2028', '\r', '\u2028x', '']) urls(mark.repeat(299999) + end);
  }
  assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms`);
  // A lone carriage return ends a line, so the fence closes and the image after it counts.
  assert.deepEqual(urls('~~~\r![a](a.png)\r~~~\r![ok](ok.png)'), [`${RAW}/ok.png`]);
});

test('code and comments do not hide what follows the other', () => {
  assert.deepEqual(urls('<!--\n```\n![a](a.png)\n-->\n![ok](ok.png)'), [`${RAW}/ok.png`]);
  assert.deepEqual(urls('```html\n<!-- open\n```\n`<!--` ![ok](ok.png)'), [`${RAW}/ok.png`]);
  assert.deepEqual(urls('<!-- a <!-- b --> ![x](x.png) <!-- ![c](c.png)\n![d](d.png) --> ![y](y.png)'), [`${RAW}/x.png`, `${RAW}/y.png`]);
});

test('an address cut in the middle of an emoji is skipped and the others kept', () => {
  assert.deepEqual(urls(`![ok](ok.png)\n![x](${'a'.repeat(1999)}\u{1F600}.png)\n![b](b.png)`), [`${RAW}/ok.png`, `${RAW}/b.png`]);
  const start = '![ok](ok.png)\n';
  const end = '![x](a';
  const text = `${start}${' '.repeat(300000 - start.length - end.length - 1)}${end}\u{1F600}.png)`;
  assert.deepEqual(urls(text), [`${RAW}/ok.png`]);
});

test('resolves paths against the README folder and the branch', () => {
  const at = (path, over) => urls(`![x](${path})`, { readmePath: 'docs/README.md', ...over })[0];
  assert.equal(at('a.png'), `${RAW}/docs/a.png`);
  assert.equal(at('./img/a.png?raw=true#x'), `${RAW}/docs/img/a.png`);
  assert.equal(at('../a.png'), `${RAW}/a.png`);
  assert.equal(at('/media/a.png'), `${RAW}/media/a.png`);
  assert.equal(at('my%20shot%23.png'), `${RAW}/docs/my%20shot%23.png`);
  assert.equal(at('100%.png'), `${RAW}/docs/100%25.png`);
  assert.equal(at('a.png', { ref: 'feature/x#1' }), 'https://raw.githubusercontent.com/octo/demo/feature/x%231/docs/a.png');
});

test('a path cannot leave the repository, however it is written', () => {
  for (const path of ['../../a.png', '/../a.png', '%2e%2e/%2e%2e/a.png', '..%2f..%2f..%2fother/repo/main/a.png']) {
    assert.deepEqual(urls(`![x](${path})`, { readmePath: 'docs/README.md' }), [], path);
  }
});

test('GitHub file page links become raw links', () => {
  assert.deepEqual(urls([
    '![a](https://github.com/octo/demo/blob/main/docs/a.png?raw=true)',
    '![b](https://github.com/octo/other/raw/v1/b.png)',
    '![c](https://github.com/octo/demo/blob/main/workflows/c.png)',
  ].join('\n')), [
    `${RAW}/docs/a.png`,
    'https://raw.githubusercontent.com/octo/other/v1/b.png',
    `${RAW}/workflows/c.png`,
  ]);
});

test('drops badges, SVGs and anything that is not a web address', () => {
  assert.deepEqual(urls([
    '![a](https://img.shields.io/npm/v/x.png)',
    '![b](https://badge.fury.io/js/x.png)',
    '![c](https://example.com/badge.svg)',
    '![d](https://github.com/octo/demo/workflows/CI/badge.png)',
    '![e](https://github.com/octo/demo/actions/workflows/ci.yml/badge.svg?branch=main)',
    '![f](logo.svg)', '![g](logo.SVG?raw=true)', '![h](logo%2Esvg)',
    '![i](data:image/png;base64,AAAA)', '![j](javascript:alert(1))', '![k](#top)', '![l](https://)', '<img src="">',
    `<img src="${ATTACHMENT}">`,
    '<img src="https://private-user-images.githubusercontent.com/1/a.png?jwt=x&amp;b=1">',
  ].join('\n')), [ATTACHMENT, 'https://private-user-images.githubusercontent.com/1/a.png?jwt=x&b=1']);
  assert.deepEqual(urls(''), []);
  assert.deepEqual(urls(undefined), []);
});

test('a hostile README is read in reasonable time', () => {
  const size = 1_000_000;
  const started = Date.now();
  for (const piece of ['![', '![[a]', '![a](', '<img ', '<img "', '<img src', '<!--', '`', '[a]:\n', '![a](((', '![a](\\']) {
    urls(piece.repeat(size / piece.length));
  }
  assert.ok(Date.now() - started < 10000, `${Date.now() - started} ms`);
});

/* ---------- folders ---------- */

const listed = (paths) => folderImagePaths(paths.map((path) => (typeof path === 'string' ? { path, size: 1 } : path)));

test('folder images: screenshots by name first, then by folder', () => {
  assert.deepEqual(listed([
    'media/m.png', 'assets/z.webp', 'docs/d.gif', 'web/images/i.jpeg', 'Screenshots/s.JPG',
    'src/App-Screenshot.png', 'docs/screenshot-2.png', 'src/other.png', 'docs/readme.md', 'images/logo.svg', 'images',
  ]), {
    logos: [],
    shots: [
      'src/App-Screenshot.png', 'docs/screenshot-2.png', 'Screenshots/s.JPG', 'web/images/i.jpeg',
      'docs/d.gif', 'assets/z.webp', 'media/m.png',
    ],
  });
});

test('folder images: telling names count in any folder', () => {
  const shots = ['banner.png', 'public/og-image.png', 'app/cover.jpg', 'src/Hero.webp', 'x/social-preview.png', 'x/thumbnail.png', 'logo-banner.png'];
  assert.deepEqual(listed(['docs/a.png', ...shots, 'public/other.png', 'screenshots/s.png']), {
    logos: [], shots: ['screenshots/s.png', ...shots, 'docs/a.png'],
  });
  assert.deepEqual(listed(['logo.png', 'public/App-Logo.png', 'dist/logo.png', 'node_modules/x/logo.png', 'logo.svg']).logos, ['logo.png', 'public/App-Logo.png']);
});

test('folder images: one file for each set of icon sizes, favicons and icon folders last', () => {
  const { logos, shots } = listed([
    'public/favicon-16x16.png', 'public/favicon-32x32.png', 'public/icon-512.png', 'public/icon-192.png', 'public/icon-1024x1024.png',
    'ios/AppIcon.appiconset/Icon-App-20x20@3x.png', 'ios/AppIcon.appiconset/Icon-App-60x60@2x.png',
    'assets/icons/home-icon.png', 'src/ui/search-icon.png', 'src/ui/icon.png', { path: 'web/logo.png', size: 5 },
    'screenshot-1.png', 'screenshot-2.png',
  ]);
  assert.deepEqual(logos, [
    'web/logo.png', 'public/icon-1024x1024.png', 'src/ui/icon.png', 'src/ui/search-icon.png', 'public/favicon-32x32.png',
    'ios/AppIcon.appiconset/Icon-App-60x60@2x.png', 'assets/icons/home-icon.png',
  ]);
  assert.deepEqual(shots, ['screenshot-1.png', 'screenshot-2.png']);
  // Without a size in one of the names, the larger file wins.
  const pair = (size) => listed([{ path: 'public/logo192.png', size: 20 }, { path: 'public/logo.png', size }]).logos;
  assert.deepEqual([pair(90), pair(5)], [['public/logo.png'], ['public/logo192.png']]);
});

const DENSITIES = ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'];

test('folder images: sizes and densities in folder names make one set', () => {
  assert.deepEqual(listed(DENSITIES.map((d) => `app/src/main/res/mipmap-${d}/app_icon.png`)).logos, ['app/src/main/res/mipmap-xxxhdpi/app_icon.png']);
  assert.deepEqual(listed(['16x16', '48x48', '512x512', '256x256'].map((d) => `data/hicolor/${d}/app-icon.png`)).logos, ['data/hicolor/512x512/app-icon.png']);
  assert.deepEqual(listed(['16', '180', '1024', '512'].map((n) => `App/Assets.xcassets/AppIcon.appiconset/${n}.png`)).logos, ['App/Assets.xcassets/AppIcon.appiconset/1024.png']);
});

test('folder images: a large app icon comes before interface icons, launcher layers are skipped', () => {
  assert.deepEqual(listed(['public/icons/close-icon.png', 'src/search-icon.png', 'public/icons/icon-48x48.png', 'public/icons/icon-512x512.png']).logos, [
    'public/icons/icon-512x512.png', 'src/search-icon.png', 'public/icons/close-icon.png',
  ]);
  const res = 'app/src/main/res/mipmap-xxxhdpi';
  assert.deepEqual(listed([
    `${res}/ic_launcher_round.webp`, `${res}/ic_launcher.webp`, `${res}/ic_launcher_foreground.webp`, `${res}/ic_launcher_background.png`,
    'app/src/main/ic_launcher-playstore.png',
  ]).logos, ['app/src/main/ic_launcher-playstore.png', `${res}/ic_launcher.webp`, `${res}/ic_launcher_round.webp`]);
});

const IOS = 'ios/Runner/Assets.xcassets';
const RES = 'android/app/src/main/res';
const FLUTTER = [
  ...DENSITIES.map((d) => `${RES}/mipmap-${d}/ic_launcher.png`),
  ...['20x20@1x', '20x20@2x', '60x60@3x', '83.5x83.5@2x', '1024x1024@1x'].map((n) => `${IOS}/AppIcon.appiconset/Icon-App-${n}.png`),
  ...['', '@2x', '@3x'].map((n) => `${IOS}/LaunchImage.imageset/LaunchImage${n}.png`),
  ...[16, 128, 1024].map((n) => `macos/Runner/Assets.xcassets/AppIcon.appiconset/app_icon_${n}.png`),
  'pubspec.yaml', 'web/favicon.png', 'web/icons/Icon-192.png', 'web/icons/Icon-512.png', 'web/icons/Icon-maskable-192.png', 'web/icons/Icon-maskable-512.png',
];
const SMALL = ['home_icon', 'menu', 'search-icon', 'search_icon', 'menu-icon', 'menu_icon', 'check-icon', 'favicon', 'mail'];
const isSmall = (path) => SMALL.some((name) => path.split('/').pop().includes(name));
// [what, files, logos offered, other images offered]
const PROJECTS = [
  ['Flutter app', [...FLUTTER, 'assets/images/onboarding.png', 'assets/images/logo.png', 'assets/icons/home_icon.png'],
    ['assets/images/logo.png', `${IOS}/AppIcon.appiconset/Icon-App-1024x1024@1x.png`], ['assets/images/onboarding.png']],
  ['Flutter app with only its web icons left at default', FLUTTER,
    [`${IOS}/AppIcon.appiconset/Icon-App-1024x1024@1x.png`, `${RES}/mipmap-xxxhdpi/ic_launcher.png`], []],
  ['Flutter app with a source icon', [...FLUTTER, 'assets/icon/icon.png', 'assets/icon/menu.png'],
    ['assets/icon/icon.png', `${IOS}/AppIcon.appiconset/Icon-App-1024x1024@1x.png`], ['assets/icon/menu.png']],
  ['Flutter app with sign-in buttons', [...FLUTTER, 'assets/images/google_logo.png', 'assets/images/apple_logo.png'],
    [`${IOS}/AppIcon.appiconset/Icon-App-1024x1024@1x.png`, `${RES}/mipmap-xxxhdpi/ic_launcher.png`], []],
  ['React Native app with sign-in buttons', ['assets/googleLogo.png', 'assets/sign-in-with-apple-logo.png', 'assets/facebook-icon.png', 'assets/icon.png'],
    ['assets/icon.png', 'assets/googleLogo.png'], []],
  ['Next.js app', ['app/icon.png', 'app/apple-icon.png', 'app/opengraph-image.png', 'public/images/team.jpg', 'public/search-icon.png', 'public/favicon-32x32.png'],
    ['app/icon.png', 'app/apple-icon.png'], ['app/opengraph-image.png', 'public/images/team.jpg']],
  ['Next.js app with a favicon generator set', ['public/favicon-16x16.png', 'public/android-chrome-192x192.png', 'public/android-chrome-512x512.png', 'public/apple-touch-icon.png', 'public/screenshots/home.png'],
    ['public/android-chrome-512x512.png', 'public/apple-touch-icon.png'], ['public/screenshots/home.png']],
  ['Android app', [
    ...DENSITIES.flatMap((d) => ['ic_launcher', 'ic_launcher_round', 'ic_launcher_foreground'].map((n) => `app/src/main/res/mipmap-${d}/${n}.webp`)),
    ...DENSITIES.map((d) => `app/src/main/res/drawable-${d}/ic_search_icon.png`),
    'app/src/main/ic_launcher-playstore.png', 'fastlane/metadata/android/en-US/images/featureGraphic.png',
    'fastlane/metadata/android/en-US/images/phoneScreenshots/1.png',
  ], ['app/src/main/ic_launcher-playstore.png', 'app/src/main/res/mipmap-xxxhdpi/ic_launcher.webp'],
  ['fastlane/metadata/android/en-US/images/phoneScreenshots/1.png', 'fastlane/metadata/android/en-US/images/featureGraphic.png']],
  ['Android app without a Play Store icon', [
    ...DENSITIES.map((d) => `app/src/main/res/drawable-${d}/ic_menu_icon.png`), ...DENSITIES.map((d) => `app/src/main/res/mipmap-${d}/ic_launcher.png`),
  ], ['app/src/main/res/mipmap-xxxhdpi/ic_launcher.png', 'app/src/main/res/drawable-xxxhdpi/ic_menu_icon.png'], []],
  ['Android app with a logo for each density', DENSITIES.flatMap((d) => [`app/src/main/res/drawable-${d}/logo.png`, `app/src/main/res/mipmap-${d}/ic_launcher.png`]),
    ['app/src/main/res/drawable-xxxhdpi/logo.png', 'app/src/main/res/mipmap-xxxhdpi/ic_launcher.png'], []],
  ['old Android app', [
    ...['mdpi', 'hdpi', 'xhdpi'].flatMap((d) => ['ic_action_share_icon', 'ic_menu_icon', 'ic_tab_icon', 'ic_x_icon', 'ic_launcher'].map((n) => `res/drawable-${d}/${n}.png`)),
  ], ['res/drawable-xhdpi/ic_launcher.png', 'res/drawable-xhdpi/ic_x_icon.png'], []],
  ['web app with only a maskable icon', ['public/maskable-icon-512x512.png', 'public/maskable-icon-192x192.png', 'public/favicon.png'],
    ['public/favicon.png', 'public/maskable-icon-512x512.png'], []],
  ['monorepo', [
    'apps/docs/public/favicon.png', 'apps/web/public/icons/menu-icon.png', 'apps/web/public/logo.png', 'apps/web/public/og-image.png',
    'packages/ui/src/assets/check-icon.png', 'packages/ui/src/assets/pattern.png',
  ], ['apps/web/public/logo.png', 'packages/ui/src/assets/check-icon.png', 'apps/docs/public/favicon.png', 'apps/web/public/icons/menu-icon.png'],
  ['apps/web/public/og-image.png', 'packages/ui/src/assets/pattern.png']],
  ['HTML site', ['img/bg.jpg', 'img/logo.png', 'img/icons/mail.png', 'favicon-32x32.png'],
    ['img/logo.png', 'favicon-32x32.png'], ['img/bg.jpg', 'img/icons/mail.png']],
];

test('folder images: what typical projects offer', async () => {
  // Each file has its path at its end, to recognise it again.
  const body = (path, logos) => (isSmall(path) ? png(32, 32, path) : logos.includes(path) ? png(192, 192, path) : png(800, 500, path));
  for (const [what, files, logos, others] of PROJECTS) {
    for (const order of [files, [...files].reverse()]) {
      const { bucket } = await collect({
        readme: null, max: 8, files: order.map((path) => ({ path, size: 1 })),
        routes: Object.fromEntries(files.map((path) => [`${RAW}/${path.split('/').map(encodeURIComponent).join('/')}`, body(path, listed(files).logos)])),
      });
      assert.deepEqual(bucket.saved.map(({ buffer }) => buffer.subarray(33).toString()), [...logos, ...others], what);
    }
  }
});

test('folder images: logos of well-known services come last', () => {
  const services = ['a/google-logo.png', 'a/GithubIcon.png', 'a/sign_in_with_apple_icon.png', 'a/logo-apple.png', 'a/stripe_logo-512.png'];
  const own = ['a/icons/close-icon.png', 'a/googly-logo.png', 'a/pineapple-logo.png', 'b/apple-touch-icon.png', 'b/apple-icon-180x180.png'];
  const { logos } = listed([...services, ...own]);
  assert.deepEqual([logos.slice(0, 5).sort(), logos.slice(5).sort()], [[...own].sort(), [...services].sort()]);
  // Unless the repository is about that service.
  const files = ['a/github-logo.png', 'a/icon.png'].map((path) => ({ path, size: 1 }));
  assert.equal(folderImagePaths(files, 'My-GitHub-Stats').logos[0], 'a/github-logo.png');
  assert.equal(folderImagePaths(files, 'demo').logos[0], 'a/icon.png');
});

test('folder images: a size above 1024 is a large one, maskable icons come last', () => {
  assert.deepEqual(listed(['x/icons/icon-512.png', 'x/icons/icon-2048.png', 'x/a-icon.png', 'x/icons/icon-maskable-512.png', 'x/icons/icon-maskable-192.png', 'x/google-logo.png']).logos, [
    'x/icons/icon-2048.png', 'x/a-icon.png', 'x/google-logo.png', 'x/icons/icon-maskable-512.png',
  ]);
  assert.deepEqual(listed(['x/maskable_icon_monochrome.png']).logos, []);
});

test('folder images: names with long runs of digits are read quickly', () => {
  const digits = '1'.repeat(100000);
  const started = Date.now();
  listed([`a/icon-${digits}.png`, `a/${digits}/icon.png`, `a/${digits}.${digits}/icon.png`, `a/icon-${`${digits}x`.repeat(3)}.png`, `a/icon${'1.'.repeat(50000)}.png`, `${'1x'.repeat(50000)}/icon.png`]);
  assert.ok(Date.now() - started < 1000, `${Date.now() - started} ms`);
});

test('folder images: icon folders come last', () => {
  assert.deepEqual(listed(['assets/icons/screenshot.png', 'docs/Icon/a.png', 'media/m.png', 'assets/b.png']).shots, [
    'assets/b.png', 'media/m.png', 'assets/icons/screenshot.png', 'docs/Icon/a.png',
  ]);
});

test('folder images: vendored, build and test folders are ignored at any depth', () => {
  const skipped = ['node_modules', 'test', 'tests', '__tests__', 'fixtures', 'vendor', 'dist', 'build', 'Pods', '.next', 'target'];
  const nothing = { logos: [], shots: [] };
  assert.deepEqual(listed(skipped.flatMap((d) => [`${d}/images/screenshot.png`, `docs/${d}/a.png`, `${d}/logo.png`])), nothing);
  assert.deepEqual(listed(['docs/test.png']).shots, ['docs/test.png']);
  assert.deepEqual(listed([{ path: 'docs/huge.png', size: 9 * 1024 * 1024 }]), nothing);
});

/* ---------- roles ---------- */

test('pickRoles chooses a landscape gallery image and a logo thumbnail', () => {
  const image = (name, width, height) => ({ url: `u:${name}`, name, width, height });
  const phone = image('phone.png', 500, 1000);
  const small = image('small.png', 399, 200);
  const wide = image('wide.png', 400, 300);
  const later = image('later.png', 1200, 800);
  const logo = image('App-Logo.png', 150, 128);
  const banner = image('logo-banner.png', 1200, 300);
  assert.deepEqual(pickRoles([phone, small, wide, later, logo]), { image: 'u:App-Logo.png', gallery: 'u:wide.png' });
  assert.deepEqual(pickRoles([small, later]), { image: 'u:later.png', gallery: 'u:later.png' });
  assert.deepEqual(pickRoles([banner]), { image: 'u:logo-banner.png', gallery: 'u:logo-banner.png' });
  assert.deepEqual(pickRoles([image('icon.png', 64, 64)]), { image: 'u:icon.png', gallery: '' });
  // Without a landscape image, the first one wide enough; a square one counts too.
  assert.deepEqual(pickRoles([small, phone, image('tall.png', 900, 1900)]), { image: 'u:phone.png', gallery: 'u:phone.png' });
  assert.deepEqual(pickRoles([phone, logo]), { image: 'u:App-Logo.png', gallery: 'u:phone.png' });
  assert.deepEqual(pickRoles([phone, later]), { image: 'u:later.png', gallery: 'u:later.png' });
  // Only small images: the largest is the thumbnail, unless one is a logo.
  const tiny = image('tiny.png', 90, 90);
  assert.deepEqual(pickRoles([tiny, small, image('dot.png', 9, 9)]), { image: 'u:small.png', gallery: '' });
  assert.deepEqual(pickRoles([small, logo]), { image: 'u:App-Logo.png', gallery: '' });
  assert.deepEqual(pickRoles([]), { image: '', gallery: '' });
  // A favicon or an interface icon is not a logo.
  const favicon = image('favicon.png', 32, 32);
  const search = image('search-icon.png', 24, 24);
  assert.deepEqual(pickRoles([favicon, search, later]), { image: 'u:later.png', gallery: 'u:later.png' });
  assert.deepEqual(pickRoles([image('icon.png', 127, 127), later]).image, 'u:later.png');
  assert.deepEqual(pickRoles([search, favicon]), { image: 'u:favicon.png', gallery: '' });
  // The size as the only name, as in an iOS icon set.
  assert.equal(pickRoles([later, image('1024.png', 1024, 1024)]).image, 'u:1024.png');
  assert.equal(pickRoles([later, image('1024.png', 900, 900)]).image, 'u:later.png');
});

/* ---------- collecting ---------- */

test('stores a README image and describes it', async () => {
  const { images, bucket, calls } = await collect({
    readme: '![x](shots/my%20shot.png)', routes: { [`${RAW}/shots/my%20shot.png`]: png(800, 500) },
  });
  const [{ path, url, ...rest }] = images;
  assert.match(path, /^public\/review\/repo_42\/[0-9a-f]{20,}\.png$/);
  assert.equal(url, `https://firebasestorage.googleapis.com/v0/b/demo.appspot.com/o/${encodeURIComponent(path)}?alt=media`);
  assert.deepEqual(rest, { name: 'my shot.png', width: 800, height: 500, source: 'readme' });
  assert.equal(bucket.saved[0].path, path);
  assert.deepEqual(bucket.saved[0].buffer, png(800, 500));
  assert.equal(bucket.saved[0].options.contentType, 'image/png');
  assert.equal(bucket.saved[0].options.metadata.cacheControl, 'public, max-age=31536000');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.ok(calls[0].init.signal instanceof AbortSignal);
  const headers = new Headers(calls[0].init.headers);
  assert.equal(headers.get('authorization'), null);
  assert.equal(headers.get('cookie'), null);
});

test('fetches only from GitHub image hosts, over plain https', async () => {
  const allowed = [
    `${RAW}/a.png`, 'https://user-images.githubusercontent.com/1/b.png',
    'https://private-user-images.githubusercontent.com/1/c.png', 'https://camo.githubusercontent.com/abc/d', ATTACHMENT, OLD_ATTACHMENT,
  ];
  const refused = [
    'https://example.com/a.png', 'http://raw.githubusercontent.com/octo/demo/main/a.png',
    'https://raw.githubusercontent.com:8443/a.png', 'https://user:pw@raw.githubusercontent.com/a.png',
    'https://user@raw.githubusercontent.com/a.png', 'https://raw.githubusercontent.com./a.png',
    'https://raw.githubusercontent.com.evil.test/a.png', 'https://raw.githubusercontent.com@evil.test/a.png',
    'https://evil.raw.githubusercontent.com/a.png', '//169.254.169.254/a.png', 'https://169.254.169.254/a.png',
    'https://[::1]/a.png', 'https://localhost/a.png', 'https://api.github.com/user',
    'https://github.com/login', 'https://github.com/user-attachments/../logout', 'https://github.com/user-attachments/files/1/a.png',
    'https://github.com/user-attachments/assets/%2e%2e/%2e%2e/logout', 'https://github.com/user-attachments/assets/..%2f..%2flogout',
    'https://github.com/user-attachments/assets/a/b', 'https://github.com/x/..%2fuser-attachments/assets/a',
    'https://github.com/octo/demo/assets/1/not-a-uuid', `${OLD_ATTACHMENT}/x`, OLD_ATTACHMENT.replace('/3325447/', '/x/'),
    OLD_ATTACHMENT.replace('/3325447', ''), OLD_ATTACHMENT.replace('octo/', ''), OLD_ATTACHMENT.replace('octo/', 'octo%2f'),
    OLD_ATTACHMENT.replace('/assets/', '/issues/'), OLD_ATTACHMENT.replace('my.demo', '%2e%2e'),
    `${S3}/1/a.png`, 'https://s3.amazonaws.com/a.png',
  ];
  const { asked } = await collect({ readme: [...refused, ...allowed].map((u) => `<img src="${u}">`).join('\n') });
  assert.deepEqual(asked(), allowed);
});

test('an attachment may redirect to the GitHub attachment bucket and nowhere else in S3', async () => {
  const [old, good] = await Promise.all([OLD_ATTACHMENT, ATTACHMENT].map((address) => collect({
    readme: `![x](${address})`,
    routes: { [address]: redirect(`${S3}/1/a.png?X-Amz-Signature=s`), [`${S3}/1/a.png`]: png() },
  })));
  assert.deepEqual(old.names, ['0d0b44e2-8f4a-4e99-9b52-a5c1c741c8f7']);
  assert.equal(good.images.length, 1);
  assert.equal(good.images[0].name, 'fe853809-ba8b-400b-83ab-a9a0da25be8a');
  assert.ok(!JSON.stringify(good.images).includes('X-Amz'));

  for (const target of ['https://evil.s3.amazonaws.com/a.png', 'https://s3.amazonaws.com/github-production-user-asset-6210df/a.png', `${S3}:444/a.png`, S3.replace('https', 'http')]) {
    for (const address of [ATTACHMENT, OLD_ATTACHMENT]) {
      const bad = await collect({ readme: `![x](${address})`, routes: { [address]: redirect(target) } });
      assert.deepEqual(bad.asked(), [address], target);
      assert.deepEqual(bad.images, []);
    }
  }
  // Only a redirect that starts at an attachment address counts.
  const viaRaw = await collect({ readme: '![x](a.png)', routes: { [`${RAW}/a.png`]: redirect(`${S3}/1/a.png`) } });
  assert.deepEqual(viaRaw.asked(), [`${RAW}/a.png`]);
});

test('every redirect is checked, and only three are followed', async () => {
  for (const target of ['http://169.254.169.254/latest/meta-data', 'https://169.254.169.254/', '//evil.test/a.png', 'http://[bad', 'file:///etc/passwd', '']) {
    const { asked, images } = await collect({ readme: '![x](a.png)', routes: { [`${RAW}/a.png`]: redirect(target) } });
    assert.deepEqual(asked(), [`${RAW}/a.png`], target);
    assert.deepEqual(images, []);
  }
  const chain = (hops) => Object.fromEntries([
    ...Array.from({ length: hops }, (_, i) => [`${RAW}/${i}.png`, redirect(`${i + 1}.png`)]),
    [`${RAW}/${hops}.png`, png()],
  ]);
  assert.equal((await collect({ readme: '![x](0.png)', routes: chain(3) })).images.length, 1);
  const tooMany = await collect({ readme: '![x](0.png)', routes: chain(4) });
  assert.equal(tooMany.images.length, 0);
  assert.equal(tooMany.calls.length, 4);
});

test('skips what cannot be used and keeps the rest', async () => {
  let pulled = 0;
  let cancelled = false;
  const endless = () => new Response(new ReadableStream({
    pull(c) { pulled += 1; c.enqueue(pulled === 1 ? png(800, 500) : new Uint8Array(1024 * 1024)); },
    cancel() { cancelled = true; },
  }));
  const names = ['missing', 'endless', 'declared', 'html', 'svg', 'pdf', 'broken', 'empty', 'zero', 'throws', 'good'];
  const { images, bucket } = await collect({
    readme: names.map((n) => `![x](${n}.png)`).join('\n'),
    routes: {
      [`${RAW}/endless.png`]: endless,
      [`${RAW}/declared.png`]: () => new Response(png(), { headers: { 'content-length': String(9 * 1024 * 1024) } }),
      [`${RAW}/html.png`]: '<html>not an image at all</html>',
      [`${RAW}/svg.png`]: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"/>',
      [`${RAW}/pdf.png`]: '%PDF-1.7 and some more bytes',
      [`${RAW}/broken.png`]: png().subarray(0, 14),
      [`${RAW}/empty.png`]: '',
      [`${RAW}/zero.png`]: png(0, 500),
      [`${RAW}/throws.png`]: () => { throw new Error('socket'); },
      [`${RAW}/good.png`]: png(),
    },
  });
  assert.deepEqual(images.map((i) => i.name), ['good.png']);
  assert.equal(bucket.saved.length, 1);
  assert.ok(cancelled);
  assert.ok(pulled <= 11, `read ${pulled} MB`);
});

test('one time limit covers the whole download, body included', async () => {
  const stalls = (url, { signal }) => new Response(new ReadableStream({
    start(c) {
      c.enqueue(png());
      signal.addEventListener('abort', () => c.error(signal.reason));
    },
  }));
  const { names } = await collect({
    readme: '![x](slow.png)![x](good.png)', timeoutMs: 50,
    routes: { [`${RAW}/slow.png`]: stalls, [`${RAW}/good.png`]: png() },
  });
  assert.deepEqual(names, ['good.png']);
});

test('a README full of stalled links does not use up the run', async () => {
  const stalls = (url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  });
  const names = Array.from({ length: 20 }, (_, i) => `${i}.png`);
  const { calls } = await collect({
    readme: names.map((n) => `![x](${n})`).join(''), timeoutMs: 50,
    routes: Object.fromEntries(names.map((n) => [`${RAW}/${n}`, stalls])),
  });
  assert.ok(calls.length <= 4, `${calls.length} requests`);
});

test('width and height follow the orientation stored in a photo', async () => {
  const { images } = await collect({
    readme: '![x](a.jpg)![x](b.jpg)',
    routes: { [`${RAW}/a.jpg`]: jpeg(800, 500, 6), [`${RAW}/b.jpg`]: jpeg(800, 500, 1) },
  });
  assert.deepEqual(images.map((i) => [i.width, i.height]), [[500, 800], [800, 500]]);
  assert.match(images[0].path, /\.jpg$/);
});

test('the same file is stored once', async () => {
  const { names, calls } = await collect({
    readme: `![x](a.png)![x](./a.png)![x](${RAW}/a.png?raw=true)![x](copy.png)![x](b.png)`,
    routes: { [`${RAW}/a.png`]: png(), [`${RAW}/copy.png`]: png(), [`${RAW}/b.png`]: png(800, 500, 'b') },
  });
  assert.deepEqual(names, ['a.png', 'b.png']);
  assert.ok(calls.length <= 4);
});

test('stops at max images and gives up after a run of dead links', async () => {
  const many = Array.from({ length: 300 }, (_, i) => `![x](${i}.png)`).join('\n');
  const live = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`${RAW}/${i}.png`, png(800, 500, String(i))]));
  const capped = await collect({ readme: many, routes: live, max: 2 });
  assert.deepEqual(capped.names, ['0.png', '1.png']);
  assert.equal(capped.calls.length, 2);

  const dead = await collect({ readme: many });
  assert.equal(dead.calls.length, 20);
  // Dead README links leave the folder images their own attempts.
  const fallback = await collect({ readme: many, files: [{ path: 'docs/a.png', size: 9 }], routes: { [`${RAW}/docs/a.png`]: png() } });
  assert.deepEqual(fallback.names, ['a.png']);
});

test('README images come first and folder images fill the places left', async () => {
  const files = [{ path: 'docs/my shot#1.png', size: 9 }];
  const routes = { [`${RAW}/docs/my%20shot%231.png`]: png(), [`${RAW}/a.png`]: png(640, 480) };
  const both = await collect({ readme: '![x](a.png)', files, routes });
  assert.deepEqual(both.images.map((i) => [i.name, i.source]), [['a.png', 'readme'], ['my shot#1.png', 'folder']]);
  for (const readme of [null, '# No images', '![x](dead.png)']) {
    const { images } = await collect({ readme, files, routes });
    assert.deepEqual(images.map((i) => [i.name, i.source]), [['my shot#1.png', 'folder']]);
  }
});

test('a logo in public/ is found although the README is full of screenshots', async () => {
  const shots = Array.from({ length: 10 }, (_, i) => `s${i}.png`);
  const paths = ['public/logo192.png', 'public/logo512.png', ...Array.from({ length: 30 }, (_, i) => `src/ui/a${i}x-icon.png`), 'docs/late.png'];
  const { names, images, asked } = await collect({
    max: undefined, readme: shots.map((n) => `![x](${n})`).join(''), files: paths.map((path) => ({ path, size: 9 })),
    routes: Object.fromEntries([...shots, ...paths].map((n) => [`${RAW}/${n}`, n.startsWith('s') && !n.includes('/') ? png(1200, 800, n) : png(192, 192, n)])),
  });
  assert.deepEqual(names, [...shots.slice(0, 7), 'logo512.png']);
  assert.equal(images[7].source, 'folder');
  assert.ok(!asked().includes(`${RAW}/public/logo192.png`) && !asked().includes(`${RAW}/docs/late.png`));
  assert.ok(asked().length <= 12, `${asked().length} requests`);
});

test('icons leave attempts for a screenshot, and a README image is not fetched twice', async () => {
  const icons = Array.from({ length: 30 }, (_, i) => `src/${'x'.repeat(i + 1)}-icon.png`);
  const paths = [...icons, 'public/logo.png', 'web/screenshot.png'];
  const { names, asked } = await collect({
    readme: '![x](public/logo.png)', files: paths.map((path) => ({ path, size: 9 })),
    routes: { [`${RAW}/public/logo.png`]: png(512, 512), [`${RAW}/web/screenshot.png`]: png() },
  });
  assert.deepEqual(names, ['logo.png', 'screenshot.png']);
  assert.equal(asked().filter((url) => url.endsWith('/logo.png')).length, 1);
});

test('an app icon is offered although interface icons are there too', async () => {
  const small = ['public/icons/close-icon.png', 'src/ui/search-icon.png', 'src/ui/x-icon.png'];
  const { names, images } = await collect({
    readme: '![x](shot.png)', files: [...small, 'public/icons/icon-512x512.png'].map((path) => ({ path, size: 9 })),
    routes: { [`${RAW}/shot.png`]: png(1200, 800), [`${RAW}/public/icons/icon-512x512.png`]: png(512, 512), ...Object.fromEntries(small.map((n) => [`${RAW}/${n}`, png(24, 24, n)])) },
  });
  assert.ok(names.includes('icon-512x512.png'));
  assert.match(pickRoles(images).image, new RegExp(images.find(({ name }) => name === 'icon-512x512.png').path.split('/').pop()));
});

test('a small icon does not take the place of a screenshot', async () => {
  const shots = Array.from({ length: 8 }, (_, i) => `s${i}.png`);
  for (const [icon, side] of [['favicon.png', 32], ['src/search-icon.png', 24]]) {
    const { names } = await collect({
      max: 8, readme: shots.map((n) => `![x](${n})`).join(''), files: [{ path: icon, size: 9 }],
      routes: { ...Object.fromEntries(shots.map((n) => [`${RAW}/${n}`, png(1200, 800, n)])), [`${RAW}/${icon}`]: png(side, side) },
    });
    assert.deepEqual(names, shots);
  }
});

test('tiny icons only fill the places left over', async () => {
  const shots = Array.from({ length: 6 }, (_, i) => `docs/s${i}.png`);
  const icons = ['a-icon.png', 'b-icon.png', 'c-icon.png', 'd-icon.png'];
  const { names } = await collect({
    max: 8, readme: null, files: [...icons, ...shots].map((path) => ({ path, size: 9 })),
    routes: Object.fromEntries([...icons.map((n) => [`${RAW}/${n}`, png(24, 24, n)]), ...shots.map((n) => [`${RAW}/${n}`, png(1200, 800, n)])]),
  });
  assert.deepEqual(names, ['a-icon.png', 'b-icon.png', 's0.png', 's1.png', 's2.png', 's3.png', 's4.png', 's5.png']);
});

test('a service logo in a folder does not take the sure place of the logo in the README', async () => {
  const shots = Array.from({ length: 8 }, (_, i) => `s${i}.png`);
  const { names, images } = await collect({
    max: 8, readme: [...shots.slice(0, 7), 'brand-logo.png'].map((n) => `![x](${n})`).join(''), files: ['a/google-logo.png'].map((path) => ({ path, size: 9 })),
    routes: { ...Object.fromEntries(shots.map((n) => [`${RAW}/${n}`, png(1200, 800, n)])), [`${RAW}/brand-logo.png`]: png(300, 300), [`${RAW}/a/google-logo.png`]: png(512, 512) },
  });
  assert.deepEqual(names, [...shots.slice(0, 7), 'brand-logo.png']);
  const service = { ...images[7], name: 'google-logo.png', url: 'u:google' };
  assert.equal(pickRoles([service, images[7]]).image, images[7].url);
  assert.equal(pickRoles([service, images[0]]).image, images[0].url);
});

test('never more than eight images', async () => {
  const many = Array.from({ length: 12 }, (_, i) => `${i}.png`);
  const { names } = await collect({
    max: 50, readme: many.map((n) => `![x](${n})`).join(''), routes: Object.fromEntries(many.map((n) => [`${RAW}/${n}`, png(800, 500, n)])),
  });
  assert.deepEqual(names, many.slice(0, 8));
});

test('the screenshot and the logo are sent first when not everything fits', async () => {
  const big = (w, h, n) => Buffer.concat([png(w, h, n), Buffer.alloc(3.5 * 1024 * 1024)]);
  const phones = ['p1.png', 'p2.png', 'p3.png', 'p4.png'];
  const { candidates } = await collect({
    max: 8, readme: [...phones, 'wide.png', 'tiny.png'].map((n) => `![x](${n})`).join(''), files: [{ path: 'logo.png', size: 9 }],
    routes: {
      ...Object.fromEntries(phones.map((n) => [`${RAW}/${n}`, big(500, 1000, n)])),
      [`${RAW}/wide.png`]: big(1200, 800, 'the wide one'), [`${RAW}/logo.png`]: big(512, 512, 'the logo here'), [`${RAW}/tiny.png`]: png(90, 90),
    },
  });
  // p1 fits next to those two; the others do not, and the tiny one does.
  assert.deepEqual(candidates.filter(({ picture }) => picture).map(({ name }) => name).sort(), ['logo.png', 'p1.png', 'tiny.png', 'wide.png']);
});

test('after a failed save the numbers still mean the pictures the model saw', async (t) => {
  const saved = new Map();
  let calls = 0;
  const bucket = { name: 'demo.appspot.com', file: (path) => ({ save: async (buffer) => {
    calls += 1;
    if (calls === 1) throw new Error('save');
    saved.set(path, buffer);
  } }) };
  const { result: { images, candidates } } = await quietly(t, () => collect({
    readme: '![x](a.png)![x](long.png)![x](b.png)![x](c.png)', bucket,
    routes: { [`${RAW}/a.png`]: png(800, 500, 'a'), [`${RAW}/long.png`]: png(800, 8001), [`${RAW}/b.png`]: png(800, 500, 'b'), [`${RAW}/c.png`]: png(800, 500, 'c') },
  }));
  let sent;
  const { proposal } = await draftProject({
    repo: { repoId: 1, name: 'demo', fullName: 'octo/demo', url: 'https://github.com/octo/demo' }, readme: null, languages: [], candidates,
    generateDraft: async (call) => { sent = call.images; return JSON.stringify({ title: 'T', desc: 'D', image: 2, gallery: 3 }); },
  });
  const bytesOf = (url) => saved.get(images.find((image) => image.url === url).path);
  assert.deepEqual(bytesOf(proposal.image), Buffer.from(sent[1].data, 'base64'));
  assert.deepEqual(bytesOf(proposal.image), png(800, 500, 'c'));
  assert.deepEqual([sent.length, bytesOf(proposal.gallery)], [2, png(800, 8001)]);
});

test('candidates carry the alt text and the pictures that may be sent', async () => {
  const MB = 1024 * 1024;
  const big = (n, mb) => Buffer.concat([png(800, 500, n), Buffer.alloc(mb * MB)]);
  const gif = Buffer.concat([Buffer.from('GIF89a'), Buffer.from([32, 3, 244, 1]), Buffer.alloc(20)]);
  const { images, candidates } = await collect({
    max: 8,
    readme: '![Main *screen*](a.png)<img alt="The logo" src="logo.png">![b](b.png)![c](c.png)![d](d.png)![g](g.gif)![h](h.png)![l](long.png)',
    routes: {
      [`${RAW}/a.png`]: big('a', 3.9), [`${RAW}/logo.png`]: png(64, 64), [`${RAW}/b.png`]: big('b', 3.8), [`${RAW}/c.png`]: big('c', 3.7),
      [`${RAW}/d.png`]: big('d', 3.6), [`${RAW}/g.gif`]: gif, [`${RAW}/h.png`]: big('h', 4), [`${RAW}/long.png`]: png(800, 8001),
    },
  });
  assert.deepEqual(candidates.map(({ alt }) => alt), ['Main *screen*', 'The logo', 'b', 'c', 'd', 'g', 'h', 'l']);
  // 12 MB together, in order; 4 MB each; no GIF; no side over 8000 pixels.
  assert.deepEqual(candidates.filter(({ picture }) => picture).map(({ name }) => name), ['a.png', 'logo.png', 'b.png', 'c.png']);
  assert.deepEqual(candidates[1].picture, { mime: 'image/png', data: png(64, 64).toString('base64') });
  assert.deepEqual(images.map(({ url }) => url), candidates.map(({ url }) => url));
  for (const image of images) assert.deepEqual(Object.keys(image).sort(), ['height', 'name', 'path', 'source', 'url', 'width']);
});

test('a README with only small images also gets folder images, within max', async () => {
  const icons = Array.from({ length: 8 }, (_, i) => `icon${i}.png`);
  const shots = Array.from({ length: 8 }, (_, i) => `docs/shot${i}.png`);
  const routes = Object.fromEntries([
    ...icons.map((n) => [`${RAW}/${n}`, png(399, 399, n)]), ...shots.map((n) => [`${RAW}/${n}`, png(400, 800, n)]),
    [`${RAW}/wide.png`, png(400, 900, 'w')],
  ]);
  const readme = (names) => names.map((n) => `![x](${n})`).join('\n');
  const files = (count) => shots.slice(0, count).map((path) => ({ path, size: 9 }));

  const one = await collect({ readme: readme(icons.slice(0, 1)), files: files(8), routes });
  assert.deepEqual(one.names, ['icon0.png', 'shot0.png', 'shot1.png', 'shot2.png', 'shot3.png', 'shot4.png']);
  assert.equal(one.images[0].source, 'readme');
  assert.equal(one.images[1].source, 'folder');
  // Many icons leave the folder half of the places, or as many as it can fill.
  const many = await collect({ readme: readme(icons), files: files(8), routes });
  assert.deepEqual(many.names, ['icon0.png', 'icon1.png', 'icon2.png', 'shot0.png', 'shot1.png', 'shot2.png']);
  assert.equal(many.bucket.saved.length, 6);
  const few = await collect({ readme: readme(icons), files: files(1), routes });
  assert.deepEqual(few.names, ['icon0.png', 'icon1.png', 'icon2.png', 'icon3.png', 'icon4.png', 'shot0.png']);
  const single = await collect({ readme: readme(icons), files: files(8), routes, max: 1 });
  assert.deepEqual(single.names, ['shot0.png']);
  const none = await collect({ readme: readme(icons), files: [], routes, max: 2 });
  assert.deepEqual(none.names, ['icon0.png', 'icon1.png']);
  // Icons beyond `max` do not cause extra downloads later on.
  const big = Array.from({ length: 5 }, (_, i) => `big${i}.png`);
  const bigRoutes = Object.fromEntries(big.map((n) => [`${RAW}/${n}`, png(800, 500, n)]));
  const enough = await collect({ readme: readme([...icons, ...big]), files: [], routes: { ...routes, ...bigRoutes }, max: 2 });
  assert.equal(enough.calls.length, icons.length + 2);
  // A screenshot after the icons still counts.
  const late = await collect({ readme: readme([...icons, 'wide.png']), files: [], routes });
  assert.deepEqual(late.names, ['icon0.png', 'icon1.png', 'icon2.png', 'icon3.png', 'icon4.png', 'wide.png']);
});

test('small folder images do not crowd out a screenshot', async () => {
  const preview = 'assets/preview.png';
  for (const [folder, count] of [['assets/icons', 8], ['assets/icons', 25], ['assets/a', 8]]) {
    const small = Array.from({ length: count }, (_, i) => `${folder}/${i}.png`);
    const { names } = await collect({
      readme: null,
      files: [...small, preview].map((path) => ({ path, size: 9 })),
      routes: Object.fromEntries([...small.map((n) => [`${RAW}/${n}`, png(32, 32, n)]), [`${RAW}/${preview}`, png(1200, 800)]]),
    });
    assert.ok(names.includes('preview.png'), `${count} in ${folder}`);
    assert.equal(names.length, 6);
  }
});

test('images beyond the memory limit are skipped', async () => {
  const { names } = await collect({
    readme: '![x](a.png)![x](big.png)![x](b.png)', maxHeldBytes: 100,
    routes: { [`${RAW}/a.png`]: png(800, 500, 'a'), [`${RAW}/big.png`]: png(800, 500, 'b'.repeat(60)), [`${RAW}/b.png`]: png(800, 500, 'c') },
  });
  assert.deepEqual(names, ['a.png', 'b.png']);
});

test('an overall deadline covers the README and the folders', async () => {
  const stalls = (url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  });
  const listed = [];
  const client = { listFiles: async () => { listed.push(1); return [{ path: 'docs/a.png', size: 9 }]; } };
  const started = Date.now();
  const cut = await collect({
    readme: '![x](icon.png)![x](slow.png)![x](never.png)', files: null, client, deadline: started + 80,
    routes: { [`${RAW}/icon.png`]: png(64, 64), [`${RAW}/slow.png`]: stalls, [`${RAW}/never.png`]: png(), [`${RAW}/docs/a.png`]: png() },
  });
  assert.ok(Date.now() - started < 2000);
  assert.deepEqual(cut.names, ['icon.png']);
  assert.equal(cut.calls.length, 2);
  assert.deepEqual(listed, []);
  // A stalled folder download ends at the same deadline.
  const folder = await collect({
    readme: '![x](icon.png)', files: [{ path: 'docs/a.png', size: 9 }], deadline: Date.now() + 80,
    routes: { [`${RAW}/icon.png`]: png(64, 64), [`${RAW}/docs/a.png`]: stalls },
  });
  assert.deepEqual(folder.names, ['icon.png']);
  const past = await collect({ readme: '![x](a.png)', routes: { [`${RAW}/a.png`]: png() }, deadline: Date.now() - 1 });
  assert.equal(past.calls.length, 0);
});

test('lists the files itself when it was not given them', async () => {
  const asked = [];
  const client = { listFiles: async (...args) => { asked.push(args); return [{ path: 'docs/b.png', size: 9 }]; } };
  const routes = { [`${RAW}/docs/b.png`]: png(), [`${RAW}/a.png`]: png() };
  await collect({ readme: '![x](a.png)', files: [], client, routes });
  assert.deepEqual(asked, []);
  const { names } = await collect({ readme: null, files: null, client, routes });
  assert.deepEqual(names, ['b.png']);
  assert.deepEqual(asked, [['octo/demo', 'main']]);
});

test('README images are kept when the file list cannot be fetched', async (t) => {
  const failing = (code) => ({ listFiles: async () => { throw Object.assign(new Error('list'), { code }); } });
  const routes = { [`${RAW}/icon.png`]: png(64, 64) };
  const bucket = fakeBucket();
  for (const code of ['github-unavailable', undefined]) {
    const { result, warnings } = await quietly(t, () => collect({ readme: '![x](icon.png)', files: null, client: failing(code), routes }));
    assert.deepEqual(result.names, ['icon.png']);
    assert.equal(warnings.length, 1);
    t.mock.restoreAll();
  }
  // The caller has to stop for these. Nothing may be left in storage.
  for (const code of ['github-auth', 'github-rate-limit']) {
    await assert.rejects(collect({ readme: '![x](icon.png)', files: null, client: failing(code), routes, bucket }), { code });
  }
  assert.deepEqual(bucket.saved, []);
});

test('a fractional deadline works', async () => {
  const { names } = await collect({ readme: '![x](a.png)', routes: { [`${RAW}/a.png`]: png() }, deadline: Date.now() + 5000.5 });
  assert.deepEqual(names, ['a.png']);
});

test('a failed save skips that image and is logged', async (t) => {
  const { result, warnings } = await quietly(t, () => collect({
    readme: '![x](a.png)![x](b.png)', bucket: { ...fakeBucket(), ...failFirstSave() },
    routes: { [`${RAW}/a.png`]: png(800, 500, 'a'), [`${RAW}/b.png`]: png(800, 500, 'b') },
  }));
  assert.deepEqual(result.names, ['b.png']);
  assert.equal(warnings.length, 1);
});

function failFirstSave() {
  let calls = 0;
  return { file: () => ({ save: async () => { calls += 1; if (calls === 1) throw new Error('save'); } }) };
}

test('an item ID that would change the storage path is refused', async () => {
  for (const itemId of ['../x', 'a/b', '', undefined, '..']) {
    await assert.rejects(collect({ readme: '![x](a.png)', routes: { [`${RAW}/a.png`]: png() }, itemId }), /item ID/);
  }
});

/* ---------- deleting ---------- */

test('deletes only unlisted review images, and one failure stops nothing', async (t) => {
  const bucket = fakeBucket({ failDelete: (p) => p.endsWith('bad.png') });
  const image = (path, url = `https://firebasestorage.googleapis.com/v0/b/demo.appspot.com/o/${encodeURIComponent(path)}?alt=media`) => ({ path, url });
  const keep = image('public/review/repo_42/keep.png');
  const { warnings } = await quietly(t, () => deleteImages({
    bucket,
    images: [
      image('public/review/repo_42/bad.png'), keep, image('public/review/repo_42/gone.png'),
      image('public/review/repo_42/keep.png', 'https://example.com/other-address'),
      image('public/cv.pdf'), image('public/review/../cv.pdf'), image('/public/review/a.png'), image('public/review/'),
      { url: 'x' }, { path: 7 }, null,
    ],
    keepUrls: [keep.url, null],
  }));
  assert.deepEqual(bucket.deleted, ['public/review/repo_42/gone.png']);
  assert.equal(warnings.length, 1);
  await deleteImages({ bucket, images: undefined, keepUrls: undefined });
});
