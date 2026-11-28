// 1ファイルの HTML (dist/CNCSlicer.html) にまとめる。
//   node tools/build.mjs           → ビルド
//   node tools/build.mjs --serve   → 変更を監視して http://localhost:5173 で配信
import * as esbuild from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist');
mkdirSync(out, { recursive: true });
const serve = process.argv.includes('--serve');

function writeHtml(js) {
  const html = readFileSync(path.join(root, 'src/index.html'), 'utf8');
  const css = readFileSync(path.join(root, 'src/styles.css'), 'utf8');
  const safeJs = js.replace(/<\/script/gi, '<\\/script');
  const page = html
    .replace('<!--STYLE-->', () => `<style>\n${css}\n</style>`)
    .replace('<!--SCRIPT-->', () => `<script>\n${safeJs}\n</script>`);
  writeFileSync(path.join(out, 'CNCSlicer.html'), page);
  writeFileSync(path.join(out, 'index.html'), page);
}

const opts = {
  entryPoints: [path.join(root, 'src/main.js')],
  bundle: true, format: 'iife', write: false, minify: !serve, sourcemap: false,
  target: ['chrome100', 'firefox100', 'safari15', 'edge100'],
  legalComments: 'none',
  plugins: [{
    name: 'html', setup(b) {
      b.onEnd(r => {
        if (r.errors.length) return;
        writeHtml(r.outputFiles[0].text);
        console.log(`built dist/CNCSlicer.html (${Math.round(r.outputFiles[0].text.length / 1024)} KB JS)`);
      });
    },
  }],
};

if (serve) {
  const ctx = await esbuild.context(opts);
  await ctx.watch();
  // HTML/CSS の変更も拾うため定期的に再ビルド
  const fs = await import('node:fs');
  for (const f of ['src/index.html', 'src/styles.css']) fs.watch(path.join(root, f), () => ctx.rebuild().catch(() => {}));
  const http = await import('node:http');
  http.createServer((req, res) => {
    try {
      const page = fs.readFileSync(path.join(out, 'index.html'));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(page);
    } catch (e) { res.writeHead(500); res.end(String(e)); }
  }).listen(5173, () => console.log('serving http://localhost:5173/'));
} else {
  await esbuild.build(opts);
}
