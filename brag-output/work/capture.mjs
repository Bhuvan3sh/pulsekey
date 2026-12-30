// Frame capture over the Chrome DevTools Protocol using headless Edge and Node's built-in WebSocket.
// Usage:
//   node capture.mjs stills <outDir> <t1,t2,...> [guides]
//   node capture.mjs frames <outDir> <fps> <duration>
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9333;
const here = resolve(import.meta.dirname);
const [mode, outDirArg, a, b, c] = process.argv.slice(2);
if (!mode || !outDirArg) throw new Error('usage: capture.mjs stills|frames <outDir> ...');
const outDir = resolve(outDirArg);
mkdirSync(outDir, { recursive: true });

const edge = spawn(EDGE, [
  '--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${join(here, 'edge-profile')}`,
  '--hide-scrollbars', '--force-device-scale-factor=1', '--window-size=1080,1920',
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--mute-audio', 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function targetUrl() {
  for (let i = 0; i < 80; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      const page = list.find((x) => x.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* not up yet */ }
    await sleep(150);
  }
  throw new Error('Edge DevTools endpoint did not come up');
}

const ws = new WebSocket(await targetUrl());
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let nextId = 1;
const pending = new Map();
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result);
  }
};
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = nextId++;
  pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
  return r.result.value;
};

try {
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1080, height: 1920, deviceScaleFactor: 1, mobile: false });
  const guides = mode === 'stills' && b === 'guides';
  const url = pathToFileURL(join(here, 'stage', process.env.PAGE ?? 'index.html')).href + (guides ? '?guides' : '');
  await send('Page.navigate', { url });
  for (let i = 0; i < 100; i++) {
    if (await evaluate('document.readyState === "complete" && !!window.__ready')) break;
    await sleep(100);
  }
  await evaluate('window.__ready');

  const shoot = async (t, file, format) => {
    await evaluate(`window.renderFrame(${t}); new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
    const shot = await send('Page.captureScreenshot', { format, ...(format === 'jpeg' ? { quality: 94 } : {}), captureBeyondViewport: false });
    writeFileSync(file, Buffer.from(shot.data, 'base64'));
  };

  if (mode === 'stills') {
    for (const t of a.split(',').map(Number)) await shoot(t, join(outDir, `t${t.toFixed(3)}.png`), 'png');
  } else {
    const fps = Number(a), duration = Number(b), total = Math.round(fps * duration);
    for (let f = 0; f < total; f++) {
      await shoot(f / fps, join(outDir, `f${String(f).padStart(4, '0')}.png`), 'png');
      if (f % 60 === 0) console.log(`frame ${f}/${total}`);
    }
    console.log(`captured ${total} frames`);
  }
} finally {
  ws.close();
  edge.kill();
}
