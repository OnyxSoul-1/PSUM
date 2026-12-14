#!/usr/bin/env node
// Opt-in DOM test for the "check my USB stick" page (public/check.html).
//
// It simulates exactly the user's situation: a PS4UPDATE.PUP sitting in F:\PS4\UPDATE\,
// picked in the browser with no server anywhere. Four cases:
//
//   1. the genuine 14.00 SYS file       -> ✅ green, "good to install", next-steps link
//   2. the same bytes named .PUP.PUP     -> still ✅ on content, ✖ on the name, offers rename
//   3. a bogus / half-downloaded file    -> ❌ red, "do not put this on the console"
//   4. the genuine 14.00 REC file        -> ⚠ amber, "this is the recovery image"
//
// jsdom is only needed for this test, so it is not a dependency. Install it on demand:
//
//   npm i --no-save jsdom && npm run test:stick
//
// With jsdom missing, the test exits 0 with a skip notice — `npm run selftest` stays offline-only.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const PUB = path.join(ROOT, 'public');

function skip(reason) {
  console.log(`\n  skip  check.html DOM test — ${reason}\n        npm i --no-save jsdom && npm run test:stick\n`);
  process.exit(0);
}

let JSDOM;
try {
  ({ JSDOM } = require(require.resolve('jsdom', { paths: [ROOT] })));
} catch {
  skip('jsdom is not installed');
}

const createMd5 = require(path.join(PUB, 'md5.js'));

/* A File stand-in with just the surface check.js uses (name, size, stream()). */
function fileOf(name, buf) {
  return {
    name,
    size: buf.length,
    _buf: buf,
    stream() {
      let sent = false;
      return {
        getReader: () => ({
          read: async () => (sent ? { done: true } : ((sent = true), { done: false, value: new Uint8Array(buf) })),
        }),
      };
    },
  };
}

const results = [];
function expect(label, cond, detail) {
  results.push([cond, label, detail]);
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}  ${label}${cond || !detail ? '' : `\n        ${detail}`}`);
}

(async () => {
  console.log('\nPSUM check.html (the USB-stick checker)\n');

  const dom = new JSDOM(fs.readFileSync(path.join(PUB, 'check.html'), 'utf8'), {
    url: 'http://127.0.0.1:3399/check.html',
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  const { window } = dom;
  const d = window.document;

  // No server exists in this scenario. Any fetch would be a bug.
  let fetches = 0;
  window.fetch = async () => {
    fetches++;
    throw new Error('this page must never touch the network');
  };
  // Force the main-thread hashing fallback: jsdom has no real Worker.
  window.Worker = class {
    constructor() {
      this.onerror = null;
      this.onmessage = null;
    }
    postMessage() {
      setTimeout(() => this.onerror && this.onerror({ message: 'no workers here' }), 1);
    }
    terminate() {}
  };
  window.URL.createObjectURL = () => 'blob:fake';

  window.eval(fs.readFileSync(path.join(PUB, 'md5.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(PUB, 'fwdata.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(PUB, 'check.js'), 'utf8'));

  const out = d.querySelector('#ckOut');
  const text = () => out.textContent.replace(/\s+/g, ' ');
  const tick = (id) => d.querySelector(id).className;

  async function run(name, buf) {
    await window.__checkFile(fileOf(name, buf));
    await new Promise((r) => setTimeout(r, 250));
  }

  /* the catalogue must be honest out of the box */
  const fw1400 = window.PSUM_STATIC.firmwares.find((f) => f.version === '14.00');
  expect('check.html ships with the real 14.00 SYS md5', fw1400.sysMd5 === '8b844e5e5bb63ed19ef64b8971b400b0', fw1400.sysMd5);
  expect('check.html ships with the real 14.00 REC md5', fw1400.recMd5 === 'f6a3206393b32855b8bf533cc5a4d29a', fw1400.recMd5);

  /* 1. the right file, the right name */
  const sys = crypto.randomBytes(64 * 1024);
  fw1400.sysMd5 = crypto.createHash('md5').update(sys).digest('hex');
  await run('PS4UPDATE.PUP', sys);
  expect('1 genuine SYS + exact name → green verdict', /This is the real 14\.00 SYS PUP/.test(text()) && /good to install/.test(text()), text().slice(0, 160));
  expect('1 result panel is good, both ticks green', out.className.includes('good') && tick('#t1').includes('ok') && tick('#t2').includes('ok'), `${out.className} / ${tick('#t1')} / ${tick('#t2')}`);
  expect('1 offers the three-minutes-after-this link', /three minutes after this/.test(out.innerHTML));
  expect('1 nothing was uploaded or fetched', fetches === 0, `${fetches} fetch call(s)`);

  /* 2. right bytes, broken name */
  await run('PS4UPDATE.PUP.PUP', sys);
  expect('2 genuine content, double extension → still green on content', /This is the real 14\.00 SYS PUP/.test(text()), text().slice(0, 160));
  expect('2 name tick is red', tick('#t2').includes('bad'), tick('#t2'));
  expect('2 offers a correctly named copy', /save a correctly named copy/.test(out.innerHTML));

  /* 3. not a firmware image at all */
  await run('PS4UPDATE.PUP', crypto.randomBytes(48 * 1024));
  expect('3 bogus file → red verdict, do not install', /not a genuine PS4 firmware image/.test(text()) && out.className.includes('bad'), text().slice(0, 160));
  expect('3 first tick is red', tick('#t1').includes('bad'), tick('#t1'));
  expect('3 tells you the hash it should have', /8b844e5e5bb63ed19ef64b8971b400b0/.test(text()));

  /* 4. the recovery image, which is a genuine file but the wrong one to use */
  const rec = crypto.randomBytes(32 * 1024);
  fw1400.recMd5 = crypto.createHash('md5').update(rec).digest('hex');
  await run('PS4UPDATE.PUP', rec);
  expect('4 genuine REC → amber, "not the one for a normal update"', /REC \(recovery\) PUP/.test(text()), text().slice(0, 160));
  expect('4 first tick is amber, not red', tick('#t1').includes('warn'), tick('#t1'));
  expect('4 warns that REC only serves Safe Mode Initialize', /wipes the console/.test(text()));

  const failed = results.filter((r) => !r[0]).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('\nTEST CRASH', e);
  process.exit(1);
});
