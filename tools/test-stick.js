#!/usr/bin/env node
// Opt-in DOM test for the "check my USB stick" page (public/check.html).
//
// It exercises the same browser flow with small synthetic buffers. It does not contain
// or authenticate any real PUP; the tests inject each buffer's digest into a test-only catalogue row.
// Six cases:
//
//   1. a buffer mapped to the 14.00 SYS hash -> ✅ green and next-steps link
//   2. same test buffer named .PUP.PUP        -> content matches, name fails, offers rename
//   3. an unmatched buffer                    -> ❌ red, don't install until identified
//   4. a buffer mapped to the 14.00 REC hash -> ⚠ amber, not a normal update
//   5. a buffer mapped to 14.02 SYS          -> ✅ green, supported target
//   6. a buffer mapped to 14.04 SYS          -> ⚠ amber, no public jailbreak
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

  /* the catalogue hash/status entries are populated */
  const fw1400 = window.PSUM_STATIC.firmwares.find((f) => f.version === '14.00');
  const fw1402 = window.PSUM_STATIC.firmwares.find((f) => f.version === '14.02');
  const fw1404 = window.PSUM_STATIC.firmwares.find((f) => f.version === '14.04');
  expect('catalogue lists the expected 14.00 SYS MD5', fw1400.sysMd5 === '8b844e5e5bb63ed19ef64b8971b400b0', fw1400.sysMd5);
  expect('catalogue lists the expected 14.00 REC MD5', fw1400.recMd5 === 'f6a3206393b32855b8bf533cc5a4d29a', fw1400.recMd5);
  expect('catalogue lists the expected 14.02 SYS MD5', fw1402.sysMd5 === '2acc318d7cafb18d7898754c8a97e2da', fw1402.sysMd5);
  expect('catalogue lists the expected 14.02 REC MD5', fw1402.recMd5 === '6abfe48f2d592e10d4977757fa9c87ee', fw1402.recMd5);
  expect('catalogue lists the expected 14.04 SYS MD5', fw1404.sysMd5 === '926ea9e11965cd77fb7bcdf5581c8301', fw1404.sysMd5);
  expect('catalogue lists the expected 14.04 REC MD5', fw1404.recMd5 === 'ed29d3d1f7242020d799a46e490873d1', fw1404.recMd5);
  expect('catalogue correctly marks 14.04 as not publicly jailbreakable', fw1404.jailbreak === false, String(fw1404.jailbreak));

  /* 1. the right file, the right name */
  const sys = crypto.randomBytes(64 * 1024);
  fw1400.sysMd5 = crypto.createHash('md5').update(sys).digest('hex');
  await run('PS4UPDATE.PUP', sys);
  expect('1 synthetic 14.00 SYS hash match + exact name → green verdict', /MD5 matches the listed 14\.00 SYS PUP/.test(text()) && /supported target/.test(text()), text().slice(0, 160));
  expect('1 result panel is good, both ticks green', out.className.includes('good') && tick('#t1').includes('ok') && tick('#t2').includes('ok'), `${out.className} / ${tick('#t1')} / ${tick('#t2')}`);
  expect('1 offers the three-minutes-after-this link', /three minutes after this/.test(out.innerHTML));
  expect('1 nothing was uploaded or fetched', fetches === 0, `${fetches} fetch call(s)`);

  /* 2. right bytes, broken name */
  await run('PS4UPDATE.PUP.PUP', sys);
  expect('2 synthetic content match, double extension → still green on content', /MD5 matches the listed 14\.00 SYS PUP/.test(text()), text().slice(0, 160));
  expect('2 name tick is red', tick('#t2').includes('bad'), tick('#t2'));
  expect('2 offers a correctly named copy', /save a correctly named copy/.test(out.innerHTML));

  /* 3. an unmatched buffer */
  await run('PS4UPDATE.PUP', crypto.randomBytes(48 * 1024));
  expect('3 unmatched buffer → red verdict, identify before install', /cannot identify this file from its listed hashes/.test(text()) && out.className.includes('bad'), text().slice(0, 160));
  expect('3 first tick is red', tick('#t1').includes('bad'), tick('#t1'));
  expect('3 tells you the 14.02 SYS hash it should have', /2acc318d7cafb18d7898754c8a97e2da/.test(text()));

  /* 4. a buffer mapped to REC hash, which is wrong for a normal update */
  const rec = crypto.randomBytes(32 * 1024);
  fw1400.recMd5 = crypto.createHash('md5').update(rec).digest('hex');
  await run('PS4UPDATE.PUP', rec);
  expect('4 REC hash match → amber, "not the one for a normal update"', /REC \(recovery\) PUP/.test(text()), text().slice(0, 160));
  expect('4 first tick is amber, not red', tick('#t1').includes('warn'), tick('#t1'));
  expect('4 warns that REC only serves Safe Mode Initialize', /wipes the console/.test(text()));

  /* 5. the requested 14.02 SYS is in the public-jailbreak range */
  const sys1402 = crypto.randomBytes(48 * 1024);
  fw1402.sysMd5 = crypto.createHash('md5').update(sys1402).digest('hex');
  await run('PS4UPDATE.PUP', sys1402);
  expect('5 14.02 SYS hash match → green verdict', /MD5 matches the listed 14\.02 SYS PUP/.test(text()) && /supported target/.test(text()), text().slice(0, 160));
  expect('5 14.02 supported SYS match gets the next-steps CTA', /three minutes after this/.test(out.innerHTML));

  /* 6. a 14.04 SYS hash match is not an install recommendation for a jailbreak user */
  const sys1404 = crypto.randomBytes(48 * 1024);
  fw1404.sysMd5 = crypto.createHash('md5').update(sys1404).digest('hex');
  await run('PS4UPDATE.PUP', sys1404);
  expect('6 14.04 SYS hash match → amber, not an install recommendation', /listed 14\.04 SYS PUP/.test(text()) && /do not install this version/.test(text()), text().slice(0, 180));
  expect('6 14.04 first tick is amber', tick('#t1').includes('warn'), tick('#t1'));
  expect('6 14.04 offers no proceed-to-update button', !/three minutes after this/.test(out.innerHTML));
  expect('6 14.04 warns that private demos are not a release', /private demo is not a public host/.test(text()));
  expect('6 nothing was uploaded or fetched', fetches === 0, `${fetches} fetch call(s)`);

  const failed = results.filter((r) => !r[0]).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed\n`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('\nTEST CRASH', e);
  process.exit(1);
});
