// Records the demo walkthrough to demo/last-look-demo.mp4, on the local simulation.
// Needs Google Chrome and ffmpeg. Uses its own data folder, port and Chrome profile.
//
//   pnpm build && tsx scripts/record-demo.ts            (add --fast to rehearse without recording)

import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const PORT = 8790;
const URL_ = `http://localhost:${PORT}`;
const work = mkdtempSync(join(tmpdir(), 'll-demo-'));
const out = resolve('demo');
mkdirSync(out, { recursive: true });
const fast = process.argv.includes('--fast');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, fast ? Math.min(ms, 120) : ms));

const server = spawn('node_modules/.bin/tsx', ['server/index.ts'], {
  env: { ...process.env, PORT: String(PORT), LL_DATA_DIR: join(work, 'data'), LL_ENGINE: 'sim' },
  stdio: 'inherit',
});
const chrome = spawn(
  process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ['--headless=new', '--remote-debugging-port=9333', `--user-data-dir=${join(work, 'chrome')}`, '--no-first-run', 'about:blank'],
  { stdio: 'ignore' },
);
const stop = () => {
  server.kill();
  chrome.kill();
};
process.on('exit', stop);

async function until<T>(what: string, f: () => Promise<T | false | null | undefined>, ms = 15_000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const v = await f().catch(() => null);
    if (v) return v;
  }
  throw new Error(`timed out waiting for ${what}`);
}

const target = await until('Chrome', async () => {
  const l = (await (await fetch('http://127.0.0.1:9333/json')).json()) as { type: string; webSocketDebuggerUrl: string }[];
  return l.find((t) => t.type === 'page');
});
await until('server', async () => (await fetch(`${URL_}/api/status`)).ok);

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let seq = 0;
const waiting = new Map<number, { ok: (v: any) => void; bad: (e: Error) => void }>();
const frames: { file: string; t: number }[] = [];
const send = (method: string, params: object = {}): Promise<any> =>
  new Promise((ok, bad) => {
    waiting.set(++seq, { ok, bad });
    ws.send(JSON.stringify({ id: seq, method, params }));
  });
ws.onmessage = (m) => {
  const d = JSON.parse(String(m.data));
  if (d.id) {
    const w = waiting.get(d.id);
    waiting.delete(d.id);
    return d.error ? w?.bad(new Error(d.error.message)) : w?.ok(d.result);
  }
  if (d.method === 'Page.screencastFrame') {
    const file = join(work, `f${String(frames.length).padStart(5, '0')}.jpg`);
    writeFileSync(file, Buffer.from(d.params.data, 'base64'));
    frames.push({ file, t: d.params.metadata.timestamp });
    void send('Page.screencastFrameAck', { sessionId: d.params.sessionId });
  }
};
const js = async (expression: string) => {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};

await send('Page.enable');
await send('WebAuthn.enable');
await send('WebAuthn.addVirtualAuthenticator', {
  options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, hasPrf: true, isUserVerified: true, automaticPresenceSimulation: true },
});
await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: work });
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1.5, mobile: false });
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `addEventListener('DOMContentLoaded', () => {
    const bar = document.createElement('div'); bar.id = 'cap';
    bar.style.cssText = 'position:fixed;left:50%;bottom:26px;transform:translateX(-50%);z-index:9999;background:#14131ff2;color:#fff;font:500 19px/1.4 -apple-system,sans-serif;padding:12px 22px;border-radius:12px;max-width:900px;text-align:center;pointer-events:none';
    bar.textContent = sessionStorage.cap || ''; bar.hidden = !bar.textContent; document.body.append(bar);
  });`,
});

const has = (text: string) => until(`"${text}"`, () => js(`document.body.innerText.includes(${JSON.stringify(text)})`));
const say = async (text: string, ms = 0) => {
  await js(`(() => { const b = document.getElementById('cap'); sessionStorage.cap = b.textContent = ${JSON.stringify(text)}; b.hidden = !b.textContent; })()`);
  await sleep(ms || 1200 + text.length * 45);
};
const click = async (text: string) => {
  const p = await until(`button "${text}"`, () =>
    js(`(() => { const e = [...document.querySelectorAll('button,a,label')].filter(x => !x.disabled && x.offsetParent && x.innerText.trim().startsWith(${JSON.stringify(text)})).at(-1);
      if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect();
      const o = document.createElement('div'); o.style.cssText = 'position:fixed;z-index:9998;border:3px solid #6d5df6;border-radius:12px;pointer-events:none;left:'+(r.x-5)+'px;top:'+(r.y-5)+'px;width:'+(r.width+4)+'px;height:'+(r.height+4)+'px'; document.body.append(o); setTimeout(() => o.remove(), 650);
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`),
  );
  await sleep(550);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
  await sleep(500);
};
const type = async (selector: string, text: string) => {
  await js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.focus(); e.select(); })()`);
  await send('Input.insertText', { text });
  await sleep(400);
};
const open = async (path: string, expect: string) => {
  await js(`location.hash = ${JSON.stringify(path)}`);
  await has(expect);
};

await send('Page.navigate', { url: URL_ });
await has('Pay grantees publicly');
await send('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: 1920, maxHeight: 1080 });

await say('Foundations publish who they fund. They rarely want to publish how much each grantee got.');
await type('.input', 'Northwind Community Foundation');
await click('Create confidential treasury');
await has('Get set up');
await click('Add funds');
await say('Money goes in publicly, like announcing the size of a grant pool.');
await click('Add funds');
await has('Move XLM into the confidential balance');
await until('funds', () => js(`!document.querySelector('.modal')`));
await sleep(700);

await open('/security', 'Encrypted backup');
await say('Lose the secrets behind a confidential balance and it can never be spent. So first: a passkey and an encrypted backup.');
await click('Add passkey');
await click('Back up with passkey');
await has('Only your passkey can open it');
await sleep(1300);

await open('/new', 'Paste from spreadsheet');
await say('Now pay four grantees in one batch.');
await click('Review');
await say('Left: what the public will see. Right: what you and your auditor see.');
await click('Send 4 payments');
await has('Auditor key');
await say('Paid. Each grantee gets a private claim link.');
await click('Public view');
await say('Outsiders see who was paid, but no amounts.');
const batch = (await (await fetch(`${URL_}/api/batches`)).json())[0];

await js(`location.href = ${JSON.stringify(batch.claimLinks[0].path)}`);
await has('Where should we send it?');
await say('The grantee opens their link. Their browser unlocks the amount and checks it against the payment.');
await click('Create a wallet for me');
await click("I've saved it");
await type('.input-affix input', '300');
await say('Withdrawals are public, so they take only 300 and the size of the grant stays private.');
await click('Withdraw');
await has('300 XLM sent to your wallet');
await say('Their passkey now guards the other 950. A leaked link alone can\'t move it.');
await click('Create a wallet for me');
await click("I've saved it");
await type('.input-affix input', '50');
await click('Withdraw');
await has('50 XLM sent to your wallet');
await sleep(900);

await open(`/batch/${batch.batchId}`, 'Auditor key');
await say('The auditor gets a read-only key for this batch.');
await click('Test it');
await click('Verify batch');
await has('Verified');
await say('Their browser checks every amount against the payment itself, and that the total adds up.', 5000);
await say('Last Look. Public grantees, private amounts, provable totals. (Recorded on the local simulation.)', 4500);
await send('Page.stopScreencast');
stop();
if (fast) {
  console.log('Rehearsal passed');
  process.exit(0);
}

const list = frames.map((f, i) => `file '${f.file}'\nduration ${Math.max(0.01, (frames[i + 1]?.t ?? f.t + 3) - f.t).toFixed(3)}`);
writeFileSync(join(work, 'list.txt'), `${list.join('\n')}\nfile '${frames.at(-1)!.file}'\n`);
const mp4 = join(out, 'last-look-demo.mp4');
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', join(work, 'list.txt'), '-vf', 'fps=30,scale=1920:1080,format=yuv420p', '-c:v', 'libx264', '-crf', '20', '-movflags', '+faststart', mp4]);
console.log(`${mp4} · ${frames.length} frames · ${(frames.at(-1)!.t - frames[0].t).toFixed(0)} s`);
process.exit(0);
