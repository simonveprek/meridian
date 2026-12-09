// Records the README media (GIFs and screenshots) from the running app via a CDP screencast.
//
// Needs Google Chrome, the app on http://localhost:5173 and the API on :8080. One-time setup:
//   npm install --no-save playwright-core ffmpeg-static
// Then, from the repo root:
//   node docs/media/record.mjs docs/media            # all scenes
//   node docs/media/record.mjs docs/media compose    # one scene: hero | compose | playback
// Screenshots come out as PNG; the README uses JPEG copies of globe/impact/log to keep them small.
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import ffmpeg from 'ffmpeg-static';

const OUT = path.resolve(process.argv[2] ?? 'out');
const ONLY = process.argv.slice(3);
const APP = 'http://localhost:5173';
const W = 1280, H = 800;
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--hide-scrollbars'],
});

async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  return { ctx, page };
}

/** Start capturing frames; returns stop() that writes a GIF. */
async function capture(page, name) {
  const dir = path.join(OUT, `.frames-${name}`);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const frames = [];
  let stopped = false;
  cdp.on('Page.screencastFrame', async (f) => {
    if (stopped) return;
    const file = path.join(dir, `${String(frames.length).padStart(5, '0')}.jpg`);
    writeFileSync(file, Buffer.from(f.data, 'base64'));
    frames.push({ file, t: f.metadata.timestamp });
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: W, maxHeight: H, everyNthFrame: 1 });
  return async ({ width = 720, fps = 10, speed = 1, skip = 0, maxSeconds = 999, colors = 128 } = {}) => {
    stopped = true;
    await cdp.send('Page.stopScreencast');
    const t0 = frames[0].t + skip;
    const list = frames.filter((f) => f.t >= t0 && f.t <= t0 + maxSeconds * speed);
    let concat = '';
    for (let i = 0; i < list.length; i++) {
      const dur = i + 1 < list.length ? (list[i + 1].t - list[i].t) / speed : 1 / fps;
      concat += `file '${list[i].file}'\nduration ${Math.max(dur, 0.001).toFixed(4)}\n`;
    }
    concat += `file '${list.at(-1).file}'\n`;
    const listFile = path.join(dir, 'list.txt');
    writeFileSync(listFile, concat);
    const gif = path.join(OUT, `${name}.gif`);
    const vf = `fps=${fps},scale=${width}:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=${colors}:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3:diff_mode=rectangle`;
    execFileSync(ffmpeg, ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile, '-vf', vf, '-loop', '0', gif]);
    const mb = (await import('node:fs')).statSync(gif).size / 1e6;
    console.log(`${name}.gif: ${list.length} frames, ${(list.at(-1).t - list[0].t).toFixed(1)}s source, ${mb.toFixed(1)} MB`);
    rmSync(dir, { recursive: true, force: true });
  };
}

async function shot(page, name) {
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
  console.log(`${name}.png`);
}

async function openHome(page) {
  await page.goto(APP);
  await page.getByRole('textbox', { name: 'Describe something that happens in the world' }).waitFor();
  await sleep(4000);
}

async function runPreset(page, title) {
  await page.getByRole('button', { name: 'Add' }).click();
  await sleep(500);
  await page.getByText(title, { exact: true }).click();
}

const scenes = {
  async hero() {
    const { ctx, page } = await newPage();
    await openHome(page);
    const stop = await capture(page, 'hero');
    await sleep(6500);
    await stop({ width: 720, fps: 10, colors: 96 });
    await shot(page, 'globe');
    await ctx.close();
  },

  async compose() {
    const { ctx, page } = await newPage();
    await openHome(page);
    const stop = await capture(page, 'compose');
    const box = page.getByRole('textbox', { name: 'Describe something that happens in the world' });
    await box.click();
    await box.pressSequentially('The Suez Canal closes for a month', { delay: 55 });
    await sleep(500);
    await box.press('Enter');
    await sleep(1500);
    await page.getByRole('button', { name: 'What happens' }).click();
    await sleep(2500);
    const run = page.getByRole('button', { name: /^Hold to run the simulation/ });
    await run.hover();
    await page.mouse.down();
    await sleep(1800);
    await page.mouse.up();
    await sleep(9000);
    await stop({ width: 720, fps: 8, speed: 1.5, maxSeconds: 17 });
    await ctx.close();
  },

  async playback() {
    const { ctx, page } = await newPage();
    await openHome(page);
    await runPreset(page, 'Pandemic in East Asia');
    await page.getByText('Exit guided playback').waitFor({ timeout: 60000 });
    const stop = await capture(page, 'playback');
    await sleep(32000);
    await stop({ width: 640, fps: 6, speed: 2.2, colors: 96, maxSeconds: 11 });
    await page.keyboard.press('Escape');
    await sleep(1500);
    await page.getByRole('button', { name: 'Impact', exact: true }).click();
    await sleep(2500);
    await shot(page, 'impact');
    await page.getByRole('button', { name: 'Impact', exact: true }).click();
    await page.getByRole('button', { name: 'Log', exact: true }).click();
    await sleep(2000);
    await shot(page, 'log');
    await page.getByRole('button', { name: 'Log', exact: true }).click();
    await page.goto(`${APP}/#/analytics`);
    await sleep(3000);
    await shot(page, 'analytics');
    for (const tab of ['Key moments', 'Scenario comparison', 'Indicators', 'Countries', 'Sectors', 'Chokepoints', 'Agents']) {
      const btn = page.getByRole('button', { name: tab, exact: true }).first();
      if ((await btn.getAttribute('aria-pressed')) !== 'true') await btn.click();
      await sleep(300);
    }
    await sleep(1500);
    const tall = await page.evaluate(() => Math.max(...[...document.querySelectorAll('*')].map((e) => e.scrollHeight)));
    await page.setViewportSize({ width: W, height: Math.min(tall + 40, 6000) });
    await sleep(2000);
    await shot(page, 'analytics-full');
    await page.setViewportSize({ width: W, height: H });
    await page.goto(`${APP}/#/method`);
    await sleep(2500);
    await shot(page, 'method');
    await ctx.close();
  },
};

for (const [name, fn] of Object.entries(scenes)) {
  if (ONLY.length && !ONLY.includes(name)) continue;
  try {
    await fn();
  } catch (e) {
    console.error(`scene ${name} failed:`, e.message);
  }
}
await browser.close();
