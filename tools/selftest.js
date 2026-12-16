#!/usr/bin/env node
// Zero-network sanity checks for the parts of PSUM that can be tested offline:
// catalogue parsing, version math, HTTP resume logic against a local server,
// and the FTP client against a throwaway in-process FTP server.
//
// Run: npm run selftest

// dedicated port: 3421 is the static-site test's, and a clash here would take the
// whole suite's exit code down with an unrelated EADDRINUSE
process.env.PORT = process.env.PORT || '3190';

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const net = require('net');
const crypto = require('crypto');
const assert = require('assert');

const catalog = require('../src/catalog');
const { compare } = require('../src/semver');
const downloader = require('../src/downloader');
const psftp = require('../src/psftp');
const importer = require('../src/importer');

const results = [];
function check(name, fn) {
  try {
    fn();
    results.push(['ok', name]);
    console.log(`  ok    ${name}`);
  } catch (e) {
    results.push(['FAIL', name, e.message]);
    console.log(`  FAIL  ${name}\n        ${e.message}`);
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    results.push(['ok', name]);
    console.log(`  ok    ${name}`);
  } catch (e) {
    results.push(['FAIL', name, e.message]);
    console.log(`  FAIL  ${name}\n        ${e.message}`);
  }
}

(async () => {
  console.log('\nPSUM selftest\n');

  /* ── catalogue ── */
  check('catalogue loads and is sorted newest-first', () => {
    const list = catalog.all();
    assert.ok(list.length >= 20, `only ${list.length} firmwares`);
    for (let i = 1; i < list.length; i++) {
      assert.ok(compare(list[i - 1].version, list[i].version) >= 0, `bad order at ${list[i].version}`);
    }
    assert.strictEqual(list[0].version, '14.04');
  });

  check('14.02 is the public jailbreak ceiling; 14.04 has no public exploit', () => {
    assert.strictEqual(catalog.kb().jailbreakMax, '14.02');
    assert.strictEqual(catalog.jailbreakInfo(catalog.find('14.04')).ok, false);
    assert.strictEqual(catalog.jailbreakInfo(catalog.find('14.02')).ok, true);
    assert.strictEqual(catalog.find('14.02').sysMd5, '2acc318d7cafb18d7898754c8a97e2da');
    assert.strictEqual(catalog.find('14.02').recMd5, '6abfe48f2d592e10d4977757fa9c87ee');
    assert.match(catalog.find('14.02').sysUrl, /archive\.midnightchannel\.net\/SonyPS\/Firmware\/download\/2acc318d7cafb18d7898754c8a97e2da\//);
    assert.strictEqual(catalog.find('14.04').sysMd5, '926ea9e11965cd77fb7bcdf5581c8301');
    assert.strictEqual(catalog.find('14.04').recMd5, 'ed29d3d1f7242020d799a46e490873d1');
  });

  check('version normalization accepts loose input', () => {
    assert.strictEqual(catalog.normalize('14'), '14.00');
    assert.strictEqual(catalog.normalize('v12.5'), '12.50');
    assert.strictEqual(catalog.normalize('fw 11.0'), '11.00');
    assert.strictEqual(catalog.find('9')?.version, '9.00');
    assert.strictEqual(catalog.find('11')?.version, '11.00');
  });

  check('version compare is numeric, not lexical', () => {
    assert.strictEqual(compare('9.60', '10.00'), -1);
    assert.strictEqual(compare('14.00', '14.02'), -1);
    assert.strictEqual(compare('14.02', '14.04'), -1);
    assert.strictEqual(compare('13.04', '13.52'), -1);
    assert.strictEqual(compare('12.50', '12.5'), 0);
    assert.strictEqual(compare('11.00', '11.50'), -1);
  });

  /* ── mega links ── */
  const mega = require('../src/mega');
  check('mega: accepts real file and folder links (file + legacy formats)', () => {
    const f = mega.parseLink('https://mega.nz/file/0Rg0CZTC#DT9EoUqPQTAN-_xK60GcmDIZpohPQRzEHdPgcoq_Aqc');
    assert.strictEqual(f.id, '0Rg0CZTC');
    assert.strictEqual(f.isFolder, false);
    const d = mega.parseLink('https://mega.nz/folder/MYRmzapS#3eZ-c0tbVzdPwMsETHRm_Q');
    assert.strictEqual(d.isFolder, true);
    const l = mega.parseLink('https://mega.nz/#!0Rg0CZTC!DT9EoUqPQTAN-_xK60GcmDIZpohPQRzEHdPgcoq_Aqc');
    assert.strictEqual(l.id, '0Rg0CZTC');
  });

  check('mega: cut-off key gets the plain-English "Wrong key length" message', () => {
    let err = null;
    try {
      mega.parseLink('https://mega.nz/file/0Rg0CZTC#DT9EoUq');
    } catch (e) {
      err = e;
    }
    assert.ok(err, 'expected a parse error');
    assert.ok(/cut off/i.test(err.message), err.message);
    assert.ok(/22–43 characters/.test(err.message), 'should say what a real key looks like');
  });

  check('mega: a real 32-byte file key is routed to megajs file(), never Storage', () => {
    // This is the regression that produced "Wrong key length. Key must be 128bit."
    // for a perfectly valid link: Storage/AES wants 16 bytes, file links carry 32.
    const { Storage, file: megaFile } = require('megajs');
    const link = 'https://mega.nz/file/0Rg0CZTC#DT9EoUqPQTAN-_xK60GcmDIZpohPQRzEHdPgcoq_Aqc';
    const parsed = mega.parseLink(link);
    assert.strictEqual(mega.keyBytes(parsed.key), 32);
    assert.throws(
      () => Storage.fromJSON({ downloadId: parsed.id, key: parsed.key, directory: true, options: {} }),
      /Wrong key length/
    );
    const f = megaFile(link);
    assert.strictEqual(f.key.length, 32);
    assert.strictEqual(f.downloadId, parsed.id);
  });

  check('mega: link with no hash is rejected with the fix', () => {
    assert.throws(() => mega.parseLink('https://mega.nz/file/0Rg0CZTC'), /no key/i);
    assert.throws(() => mega.parseLink('https://example.com/x#y'), /Not a MEGA link/);
    assert.throws(() => mega.parseLink('not a url'), /does not look like a URL/);
  });

  /* ── http resume ── */
  const payload = crypto.randomBytes(300 * 1024);
  const goodMd5 = crypto.createHash('md5').update(payload).digest('hex');
  const tmpPort = 3411;
  const srv = http.createServer((req, res) => {
    const range = req.headers.range;
    if (range) {
      const start = parseInt(range.match(/bytes=(\d+)-/)[1], 10);
      res.writeHead(206, {
        'content-type': 'application/octet-stream',
        'content-length': payload.length - start,
        'content-range': `bytes ${start}-${payload.length - 1}/${payload.length}`,
        'accept-ranges': 'bytes',
      });
      return res.end(payload.subarray(start));
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': payload.length, 'accept-ranges': 'bytes' });
    res.end(payload);
  });

  await new Promise((r) => srv.listen(tmpPort, '127.0.0.1', r));

  // a previous interrupted run can leave a partial file behind; the resume
  // logic would happily append to it, so start the http tests from a clean slate
  for (const stale of ['PS4UPDATE_12.00_SYS.PUP', 'PS4UPDATE_12.02_SYS.PUP', 'PS4UPDATE_6.72_SYS.PUP']) {
    const p = path.join(downloader.DOWNLOAD_DIR, stale);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }

  await checkAsync('http download -> md5 verify', async () => {
    const out = downloader.start({ version: '12.00', kind: 'sys', md5: goodMd5, source: { type: 'http', link: `http://127.0.0.1:${tmpPort}/PS4UPDATE.PUP` } });
    assert.ok(out.job, out.error);
    const job = await waitJob(out.job.id);
    assert.strictEqual(job.state, 'done', job.error || job.state);
    assert.strictEqual(job.verified, true);
    assert.strictEqual(job.actualMd5, goodMd5);
    assert.ok(job.total === payload.length, `size ${job.total}`);
  });

  await checkAsync('resume: partial file is continued, not restarted', async () => {
    const dest = path.join(downloader.DOWNLOAD_DIR, 'PS4UPDATE_12.02_SYS.PUP');
    fs.writeFileSync(dest, payload.subarray(0, 100 * 1024));
    const out = downloader.start({ version: '12.02', kind: 'sys', md5: goodMd5, source: { type: 'http', link: `http://127.0.0.1:${tmpPort}/PS4UPDATE.PUP` } });
    const job = await waitJob(out.job.id);
    assert.strictEqual(job.state, 'done', job.error || job.state);
    assert.strictEqual(fs.statSync(dest).size, payload.length);
    assert.strictEqual(job.verified, true);
  });

  await checkAsync('bad md5 is rejected and flagged', async () => {
    const out = downloader.start({ version: '6.72', kind: 'sys', md5: 'deadbeefdeadbeefdeadbeefdeadbeef', source: { type: 'http', link: `http://127.0.0.1:${tmpPort}/PS4UPDATE.PUP` } });
    const job = await waitJob(out.job.id);
    assert.strictEqual(job.state, 'error');
    assert.ok(/MD5 mismatch/.test(job.error), job.error);
  });

  check('unknown firmware is refused', () => {
    const out = downloader.start({ version: '99.99', source: { type: 'http', link: 'http://x/y' } });
    assert.ok(out.error && /Unknown firmware/.test(out.error));
  });

  check('missing source gives a usable error', () => {
    const out = downloader.start({ version: '11.00' });
    assert.ok(out.error && /source/i.test(out.error));
  });

  srv.close();

  /* ── local import ── */
  await checkAsync('import: reads a real PUP from disk, hashes it, names it canonically', async () => {
    const src = path.join(os.tmpdir(), `psum-import-${Date.now()}.PUP`);
    fs.writeFileSync(src, Buffer.alloc(1024, 7));
    const out = await importer.fromPath(src, { version: '14.00', kind: 'sys' });
    assert.strictEqual(out.name, 'PS4UPDATE_14.00_SYS.PUP');
    assert.strictEqual(out.version, '14.00');
    assert.strictEqual(out.kind, 'sys');
    assert.strictEqual(out.size, 1024);
    assert.strictEqual(out.md5, crypto.createHash('md5').update(Buffer.alloc(1024, 7)).digest('hex'));
    assert.strictEqual(out.verified, false, 'a 1KB random file must fail the 14.00 md5 check');
    assert.ok(out.warnings.some((w) => /Only .*400 MB|too small/i.test(w) || /400 MB/.test(w)), 'should warn about the size');
    assert.ok(out.warnings.some((w) => /MD5 does NOT match/.test(w)));
    fs.unlinkSync(out.file);
  });

  await checkAsync('import: a matching hash identifies version and kind by itself', async () => {
    // 14.00 SYS md5 is 8b844e5e...; pretend our file is that by asking the matcher directly
    const match = importer.findByMd5('8B844E5E5BB63ED19EF64B8971B400B0');
    assert.deepStrictEqual(match, { version: '14.00', kind: 'sys' });
    const rec = importer.findByMd5('f6a3206393b32855b8bf533cc5a4d29a');
    assert.strictEqual(rec.kind, 'rec');
    assert.strictEqual(importer.findByMd5('deadbeef'), null);
  });

  await checkAsync('import: unknown paths and relative paths are refused with the fix', async () => {
    let e1 = null;
    try {
      await importer.fromPath('/definitely/not/here.PUP', {});
    } catch (e) {
      e1 = e;
    }
    assert.ok(e1 && /No such file/.test(e1.message), e1 && e1.message);
    let e2 = null;
    try {
      await importer.fromPath('PS4UPDATE.PUP', {});
    } catch (e) {
      e2 = e;
    }
    assert.ok(e2 && /absolute path/i.test(e2.message), e2 && e2.message);
  });

  /* ── ftp ── */
  const ftpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'psum-ftptest-'));
  const ftpPort = 3421;
  const ftpSrv = startDummyFtp(ftpPort, ftpDir);

  await checkAsync('ftp probe lists root', async () => {
    const r = await psftp.probe({ host: '127.0.0.1', port: ftpPort });
    assert.strictEqual(r.ok, true);
    assert.ok(Array.isArray(r.entries));
  });

  await checkAsync('ftp upload writes the file with correct bytes', async () => {
    const src = path.join(downloader.DOWNLOAD_DIR, 'PS4UPDATE_12.00_SYS.PUP');
    const out = await psftp.upload({ host: '127.0.0.1', port: ftpPort, file: src, remoteDir: '/' });
    assert.strictEqual(out.ok, true);
    const landed = path.join(ftpDir, path.basename(src));
    assert.ok(fs.existsSync(landed), 'file did not land on the "console"');
    assert.strictEqual(fs.statSync(landed).size, fs.statSync(src).size);
    assert.strictEqual(crypto.createHash('md5').update(fs.readFileSync(landed)).digest('hex'), goodMd5);
  });

  await checkAsync('ftp refused connection produces the ECONNREFUSED hint', async () => {
    let err = null;
    try {
      await psftp.probe({ host: '127.0.0.1', port: 1 });
    } catch (e) {
      err = e;
    }
    assert.ok(err, 'expected an error');
    assert.ok(/ECONNREFUSED/.test(err.message), err.message);
    assert.ok(err.ftpHint && /GoldHEN/.test(err.ftpHint), 'expected the GoldHEN hint');
  });

  ftpSrv.close();
  fs.rmSync(ftpDir, { recursive: true, force: true });

  /* ── cleanup + summary ── */
  const failed = results.filter((r) => r[0] === 'FAIL');
  console.log(`\n${results.length - failed.length}/${results.length} checks passed\n`);
  if (failed.length) process.exit(1);
  // leave the downloads dir with no huge artefacts behind
  for (const f of fs.readdirSync(downloader.DOWNLOAD_DIR)) {
    if (/^PS4UPDATE_(12\.00|12\.02|6\.72)_SYS\.PUP$/.test(f)) fs.unlinkSync(path.join(downloader.DOWNLOAD_DIR, f));
  }
  process.exit(0);
})();

function waitJob(id, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const timer = setInterval(() => {
      const job = downloader.getJob(id);
      if (!job) return;
      if (['done', 'error', 'cancelled'].includes(job.state)) {
        clearInterval(timer);
        resolve(job);
      } else if (Date.now() - t0 > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`download job timed out in state ${job.state}`));
      }
    }, 120);
  });
}

/* A tiny FTP server good enough for basic-ftp: USER/PASS/SYST/FEAT/PWD/TYPE
   STRU, PASV/EPSV, LIST, CWD, SIZE, STOR, RETR, QUIT. Test-only. */
function startDummyFtp(port, root) {
  const server = net.createServer((sock) => {
    let buf = '';
    let dataServer = null;
    let pendingResolver = null;
    let pendingSock = null;
    const reply = (line) => sock.write(line + '\r\n');

    function openData() {
      return new Promise((resolve) => {
        if (dataServer) dataServer.close();
        dataServer = net.createServer((ds) => {
          ds.on('error', () => {});
          dataServer.close();
          dataServer = null;
          if (pendingResolver) {
            const r = pendingResolver;
            pendingResolver = null;
            r(ds);
          } else {
            pendingSock = ds;
          }
        });
        dataServer.listen(0, '127.0.0.1', () => {
          const p = dataServer.address().port;
          reply(`227 Entering Passive Mode (127,0,0,1,${p >> 8},${p & 255})`);
        });
      });
    }
    function getData() {
      return new Promise((resolve) => {
        if (pendingSock) {
          const s = pendingSock;
          pendingSock = null;
          resolve(s);
        } else {
          pendingResolver = resolve;
        }
      });
    }

    reply('220 psum-test');
    sock.on('data', (chunk) => {
      buf += chunk.toString('latin1');
      let idx;
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        handle(line).catch(() => {});
      }
    });
    sock.on('error', () => {});

    async function handle(line) {
      const [cmdRaw, ...rest] = line.split(' ');
      const cmd = cmdRaw.toUpperCase();
      const arg = rest.join(' ');
      if (cmd === 'USER') return reply('331 any password');
      if (cmd === 'PASS') return reply('230 logged in');
      if (cmd === 'SYST') return reply('215 UNIX Type: L8');
      if (cmd === 'FEAT') return reply('211-Features:\r\n UTF8\r\n SIZE\r\n MDTM\r\n211 End');
      if (cmd === 'TYPE' || cmd === 'OPTS' || cmd === 'STRU') return reply('200 ok');
      if (cmd === 'PWD') return reply('257 "/"');
      if (cmd === 'CWD' || cmd === 'MKD') return reply('250 ok');
      if (cmd === 'SIZE') {
        const p = path.join(root, path.basename(arg));
        return reply(fs.existsSync(p) ? `213 ${fs.statSync(p).size}` : '550 no file');
      }
      if (cmd === 'PASV' || cmd === 'EPSV') return openData();
      if (cmd === 'LIST' || cmd === 'MLSD') {
        const ds = await getData();
        reply('150 here comes the listing');
        const names = fs.readdirSync(root);
        ds.end(names.map((n) => `-rw-r--r-- 1 ftp ftp ${fs.statSync(path.join(root, n)).size} Jan 1 00:00 ${n}`).join('\r\n') + '\r\n');
        ds.on('close', () => reply('226 listing done'));
        return;
      }
      if (cmd === 'STOR') {
        const ds = await getData();
        reply('150 ready for data');
        const out = fs.createWriteStream(path.join(root, path.basename(arg)));
        ds.pipe(out);
        ds.on('error', () => {});
        out.on('close', () => reply('226 transfer complete'));
        return;
      }
      if (cmd === 'RETR') {
        const p = path.join(root, path.basename(arg));
        if (!fs.existsSync(p)) return reply('550 no file');
        const ds = await getData();
        reply('150 sending');
        fs.createReadStream(p).pipe(ds);
        ds.on('close', () => reply('226 transfer complete'));
        return;
      }
      if (cmd === 'DELE') {
        const p = path.join(root, path.basename(arg));
        if (fs.existsSync(p)) fs.unlinkSync(p);
        return reply('250 deleted');
      }
      if (cmd === 'QUIT') {
        reply('221 bye');
        return sock.end();
      }
      return reply('502 not implemented');
    }
  });
  server.listen(port, '127.0.0.1');
  return server;
}
