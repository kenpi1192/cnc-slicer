// README 用スクリーンショットを Chrome (ヘッドレス) で撮る: npm run build && node tools/screenshots.mjs
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function shot(hash, name, ready) {
  const port = 9333;
  const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'cncshot-'))}`,
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--hide-scrollbars', '--window-size=1440,860',
    `file://${root}/dist/index.html#${hash}`], { stdio: 'ignore' });
  let ws;
  try {
    let target;
    for (let i = 0; i < 50 && !target; i++) {
      await sleep(200);
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find(t => t.type === 'page'); } catch { /* starting */ }
    }
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise(r => ws.addEventListener('open', r));
    let id = 0; const pending = new Map();
    ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); } });
    const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
    const evalJs = async (expr) => { const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true }); return r && r.result ? r.result.value : undefined; };
    let ok = false;
    for (let i = 0; i < 300 && !ok; i++) { await sleep(200); ok = !!(await evalJs(`(() => { try { return ${ready}; } catch (e) { return false; } })()`)); }
    if (!ok) throw new Error(`${name}: 表示が整いませんでした`);
    await evalJs("document.querySelector('#toast').classList.add('hidden')");
    await sleep(1500);
    const s = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(root, 'docs', `screenshot-${name}.png`), Buffer.from(s.data, 'base64'));
    console.log('saved', name);
  } finally {
    if (ws) ws.close();
    chrome.kill();
    await sleep(500);
  }
}

await shot('demo', 'prepare', "document.querySelectorAll('.part').length > 0");
await shot('demo-preview', 'preview', "!document.querySelector('#simbar').classList.contains('hidden')");
await shot('demo-sim', 'simulation', "document.querySelector('#simInfo').textContent.includes('完了')");
