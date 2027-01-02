/* Pictures of one section in every size and both themes, for the look check before a change is shown.
 *
 *   node scripts/visual-shots.mjs <outDir> --url http://localhost:3107 [--section work] [--part .exp-folder] [--content live.json]
 *     [--set cosmetics.workFullLogo=true]... [--click ".exp-tab"]... [--widths 1440,390] [--themes dark,light] [--tag name]
 *
 * Needs a server of public/. Sends the content only to the page (admin preview), never to Firestore.
 * Set CHROME to a browser program if Playwright has none of its own. Prints page errors and sideways overflow.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const [outDir, ...rest] = process.argv.slice(2);
const options = { set: [], click: [] };
for (let i = 0; i < rest.length; i += 2) {
  const key = rest[i].replace(/^--/, '');
  if (Array.isArray(options[key])) options[key].push(rest[i + 1]);
  else options[key] = rest[i + 1];
}
if (!outDir || !options.url) throw new Error('Usage: visual-shots.mjs <outDir> --url <address> [options]');
const { section = 'work', tag = section } = options;
const widths = (options.widths || '1440,1100,760,390,330').split(',').map(Number);
const themes = (options.themes || 'dark,light').split(',');
const content = options.content ? JSON.parse(fs.readFileSync(options.content, 'utf8')) : {};
fs.mkdirSync(outDir, { recursive: true });

const parse = (text) => { try { return JSON.parse(text); } catch { return text; } };
const sets = options.set.map((pair) => {
  const at = pair.indexOf('=');
  return [pair.slice(0, at).split('.'), parse(pair.slice(at + 1))];
});

const browser = await chromium.launch({ executablePath: process.env.CHROME || undefined });
const shoot = async (width, theme) => {
  const isPhone = width < 900;
  const page = await browser.newPage({ viewport: { width, height: 2400 }, isMobile: isPhone, hasTouch: isPhone, deviceScaleFactor: 2 });
  const name = `${tag}_${width}_${theme}`;
  page.on('pageerror', (error) => console.log(name, 'PAGE ERROR', error.message));
  await page.goto(`${options.url}/?adminpreview=1`);
  await page.waitForSelector(`#${section}`, { state: 'attached' });
  await page.evaluate(({ content, sets, theme }) => {
    const next = structuredClone({ ...window.PORTFOLIO_DEFAULTS, ...content });
    next.cosmetics = { ...window.PORTFOLIO_DEFAULTS.cosmetics, ...content.cosmetics, theme };
    for (const [keys, value] of sets) {
      const last = keys.at(-1);
      keys.slice(0, -1).reduce((at, key) => (at[key] ??= {}), next)[last] = value;
    }
    window.postMessage({ type: 'amritos:preview', content: next }, '*');
  }, { content, sets, theme });
  await page.waitForTimeout(900);
  await page.evaluate((theme) => { document.documentElement.dataset.theme = theme; }, theme);
  // The menu bar and the drawn cursor would cover the part in the picture.
  await page.addStyleTag({ content: '.menubar, [class*="cursor"] { visibility: hidden !important; }' });
  const place = page.locator(options.part || `#${section}`).first();
  await place.evaluate((node) => node.scrollIntoView({ block: 'start', behavior: 'instant' }));
  for (const selector of options.click) {
    await page.locator(selector).first().click();
    await page.waitForTimeout(300);
  }
  await page.mouse.move(0, 0);
  await page.waitForTimeout(3000);
  await place.screenshot({ path: path.join(outDir, `${name}.png`) });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  console.log(name, overflow > 0 ? `OVERFLOW ${overflow}px` : 'ok');
  await page.close();
};
const jobs = widths.flatMap((width) => themes.map((theme) => [width, theme]));
for (let i = 0; i < jobs.length; i += 5) await Promise.all(jobs.slice(i, i + 5).map((job) => shoot(...job)));
await browser.close();
