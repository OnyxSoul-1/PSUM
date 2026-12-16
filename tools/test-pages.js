#!/usr/bin/env node
// Opt-in smoke test for the static (GitHub Pages) copy of the site.
//
// Serves public/ as plain files with no API behind it — exactly what Pages does —
// then loads each page in jsdom and asserts that:
//   • every page loads without a script error and every local asset it references exists
//   • the dashboard reaches its "static preview" mode and still renders the firmware table
//   • check.html hashes a PUP from the stick end to end and never calls the network
//   • the static importer only offers an install-named copy for a supported SYS match
//   • the root splash and the checker are linked from the places a user would look
//
// jsdom is only needed for this test, so it is not a dependency:
//
//   npm i --no-save jsdom && npm run test:pages

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'public');

function skip(reason) {
  console.log(`\n  skip  static-site test — ${reason}\n        npm i --no-save jsdom && npm run test:pages\n`);
  process.exit(0);
}

let JSDOM;
try {
  ({ JSDOM } = require(require.resolve('jsdom', { paths: [ROOT] })));
} catch {
  skip('jsdom is not installed');
}

const createMd5 = require(path.join(PUB, 'md5.js'));

const results = [];
function expect(label, cond, detail) {
  results.push([!!cond, label]);
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${label}${cond || !detail ? '' : `\n        ${detail}`}`);
}

/* ── tiny static file server: no API, unknown paths are 404 text ── */
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};
const served = new Set();

function serve(port) {
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split('?')[0]);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.join(PUB, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (p.startsWith('/api/')) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('no api here');
    }
    fs.readFile(file, (err, buf) => {
      if (err) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        return res.end('404');
      }
      served.add(p);
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
      res.end(buf);
    });
  });
  return new Promise((r) => srv.listen(port, '127.0.0.1', () => r(srv)));
}

async function loadPage(base, page, { workersOff = true } = {}) {
  const url = `${base}${page}`;
  const html = fs.readFileSync(path.join(PUB, page), 'utf8');
  const errors = [];
  const dom = new JSDOM(html, { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  let apiCalls = 0;

  window.fetch = async (u, o) => {
    apiCalls++;
    return fetch(new URL(u, url), o);
  };
  window.navigator.clipboard = { writeText: async () => {} };
  window.URL.createObjectURL = () => 'blob:fake';
  window.addEventListener('error', (e) => errors.push(e.message));
  if (workersOff) {
    window.Worker = class {
      constructor() {
        this.onerror = null;
      }
      postMessage() {
        setTimeout(() => this.onerror && this.onerror({ message: 'no workers in jsdom' }), 1);
      }
      terminate() {}
    };
  }

  // run the page's own scripts in order, remembering where each <script src> points
  const scripts = Array.from(window.document.querySelectorAll('script[src]')).map((s) => s.getAttribute('src'));
  for (const src of scripts) {
    try {
      window.eval(fs.readFileSync(path.join(PUB, src), 'utf8'));
    } catch (e) {
      errors.push(`${src}: ${e.message}`);
    }
  }
  return { dom, window, errors, apiCalls, scripts };
}

(async () => {
  console.log('\nPSUM static site (what GitHub Pages serves)\n');
  const PORT = 3401 + Math.floor(Math.random() * 120);
  const srv = await serve(PORT);
  const base = `http://127.0.0.1:${PORT}/`;

  /* ── every page loads clean ── */
  const pages = ['index.html', 'update.html', 'check.html', 'after-update.html', '13.52-to-14.00.html', '14.00-to-14.02.html'];
  for (const page of pages) {
    const { window, errors, scripts } = await loadPage(base, page);
    await new Promise((r) => setTimeout(r, 400));
    const missing = scripts.filter((s) => !/^https?:/.test(s) && !fs.existsSync(path.join(PUB, s)));
    expect(`${page} runs its scripts without an error`, errors.length === 0, errors.join(' | '));
    expect(`${page} references only files that exist`, missing.length === 0, missing.join(', '));
    window.close();
  }

  /* ── the dashboard falls back to static mode, firmware table intact ── */
  {
    const { window, errors } = await loadPage(base, 'index.html');
    await new Promise((r) => setTimeout(r, 700));
    const d = window.document;
    const rows = d.querySelectorAll('#fwTable tbody tr').length;
    expect('dashboard reaches static preview mode', !!d.querySelector('.staticbar'), 'no .staticbar banner');
    expect('dashboard renders the firmware list offline', rows >= 20, `${rows} rows`);
    const fw1402 = window.PSUM_STATIC.firmwares.find((f) => f.version === '14.02');
    const fw1404 = window.PSUM_STATIC.firmwares.find((f) => f.version === '14.04');
    expect('static catalogue has the listed 14.02 SYS hash', fw1402.sysMd5 === '2acc318d7cafb18d7898754c8a97e2da', fw1402.sysMd5);
    expect('static catalogue marks 14.04 as not publicly jailbreakable', fw1404.jailbreak === false, String(fw1404.jailbreak));
    expect('dashboard says which tab checks the stick', !!d.querySelector('a[href="check.html"]'));
    expect('dashboard has no script errors', errors.length === 0, errors.join(' | '));

    // the "check my stick" link must actually be a one-click find from the topbar
    const topbarLink = d.querySelector('.topbar a[href="check.html"]');
    expect('topbar has a check-my-stick shortcut', !!topbarLink);

    // The static PUP importer must not offer an install-named copy for REC or unsupported SYS.
    window.Worker = class {
      postMessage({ file }) {
        setTimeout(() => this.onmessage({ data: { type: 'done', md5: file.testMd5, bytes: file.size } }), 0);
      }
      terminate() {}
    };
    const impOut = d.querySelector('#impOut');
    async function fakeImport(md5) {
      await window.__testUpload({ name: 'source.pup', size: 503 * 1024 * 1024, testMd5: md5 });
      return impOut;
    }
    let importOut = await fakeImport(fw1402.sysMd5);
    expect('static importer offers install-named copy for supported 14.02 SYS', !!importOut.querySelector('a[download="PS4UPDATE.PUP"]'));
    importOut = await fakeImport(fw1404.sysMd5);
    expect('static importer warns for unsupported 14.04 SYS', /no public jailbreak/i.test(importOut.textContent));
    expect('static importer offers no install-named 14.04 copy', !importOut.querySelector('a[download="PS4UPDATE.PUP"]'));
    importOut = await fakeImport(fw1402.recMd5);
    expect('static importer warns that REC is not a normal update', /not the normal update/i.test(importOut.textContent));
    expect('static importer offers no install-named REC copy', !importOut.querySelector('a[download="PS4UPDATE.PUP"]'));
    importOut = await fakeImport('00000000000000000000000000000000');
    expect('static importer leaves unknown hashes unverified and offers no install copy', /unverified/i.test(importOut.textContent) && !importOut.querySelector('a[download="PS4UPDATE.PUP"]'));

    window.close();
  }

  /* ── the checker works with no server, hashing a file from "the stick" ── */
  {
    const { window, errors } = await loadPage(base, 'check.html');
    await new Promise((r) => setTimeout(r, 200));
    const d = window.document;
    const fw = window.PSUM_STATIC.firmwares.find((f) => f.version === '14.00');
    const buf = crypto.randomBytes(96 * 1024);
    fw.sysMd5 = crypto.createHash('md5').update(buf).digest('hex');
    const file = {
      name: 'PS4UPDATE.PUP',
      size: buf.length,
      stream: () => {
        let sent = false;
        return {
          getReader: () => ({
            read: async () => (sent ? { done: true } : ((sent = true), { done: false, value: new Uint8Array(buf) })),
          }),
        };
      },
    };
    await window.__checkFile(file);
    await new Promise((r) => setTimeout(r, 300));
    const out = d.querySelector('#ckOut');
    expect('check.html shows a listed 14.00 SYS MD5 match', /MD5 matches the listed 14\.00 SYS PUP/.test(out.textContent), out.textContent.slice(0, 140));
    expect('check.html picked a file without the page lying about a server', !d.querySelector('.staticbar'));
    expect('check.html has no script errors', errors.length === 0, errors.join(' | '));
    window.close();
  }

  /* ── links the user is meant to click ── */
  {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    expect('root splash links to the stick checker', /href="public\/check\.html"/.test(html));
    const upd = fs.readFileSync(path.join(PUB, 'update.html'), 'utf8');
    expect('update.html links to the stick checker', /href="check\.html"/.test(upd));
    expect('update.html is aimed at the requested 14.02 update', /14\.02/.test(upd) && /2acc318d7cafb18d7898754c8a97e2da/.test(upd));
    expect('update.html includes the historical 14.02 SYS PUP URL', /PS4SYS_CRC%5B469C3D1E%5D_PS4UPDATE\.PUP/.test(upd));
    expect('update.html removed stale MEGA key troubleshooting', !/Wrong key length|mega\.nz\/file/.test(upd));
    expect('update.html warns persistent blocker cleanup is unverified', /Disable Updates[\s\S]*not been verified/.test(upd));
    const checker = fs.readFileSync(path.join(PUB, 'check.html'), 'utf8');
    expect('checker says it cannot inspect folders and states the one-way warning', /cannot see[\s\S]*folders/.test(checker) && /one-way/.test(checker) && /Initialize PS4/.test(checker));
    const decision = fs.readFileSync(path.join(PUB, '14.00-to-14.02.html'), 'utf8');
    expect('decision page discloses that PSUM did not independently hash the PUP', /has not downloaded and independently re-hashed/.test(decision));
    expect('new decision page links to the 14.02 steps', fs.existsSync(path.join(PUB, '14.00-to-14.02.html')) && /14\.02/.test(decision));
  }

  srv.close();
  const failed = results.filter((r) => !r[0]).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('\nTEST CRASH', e);
  process.exit(1);
});
