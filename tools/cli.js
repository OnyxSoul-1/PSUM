#!/usr/bin/env node
/**
 * psum - tiny CLI for people who live in the terminal.
 *
 *   psum list [--jb]                    firmware table
 *   psum info <version>                 one firmware + jailbreak status
 *   psum get <version> --link <url>     download a PUP (MD5 checked)
 *        [--kind sys|rec] [--md5 <hash>]
 *   psum files                          what's in ./downloads
 *   psum md5 <file>                     hash a local file
 *   psum import <file>                  take a PUP you already have (USB/Downloads),
 *        [--version 14.00] [--kind sys] hash it, match it to the catalogue, file it
 *   psum send <file> --host <ip>        FTP upload to a jailbroken PS4
 *        [--port 2121] [--dir /] [--name PS4UPDATE.PUP]
 *   psum probe --host <ip>              test the GoldHEN FTP server
 *   psum ls --host <ip> [--dir /]       list a folder on the console
 *   psum scan [--subnet 192.168.1] [--limit 254]
 *   psum hosts                          print the URLs to open on the PS4 / phone
 */
'use strict';

const catalog = require('../src/catalog');
const downloader = require('../src/downloader');
const psftp = require('../src/psftp');
const importer = require('../src/importer');
const discover = require('../src/discover');
const { compare } = require('../src/semver');

const argv = process.argv.slice(2);
const cmd = argv[0];
const rest = argv.slice(1);

function arg(name, fallback) {
  const i = rest.indexOf(`--${name}`);
  if (i >= 0 && rest[i + 1] && !rest[i + 1].startsWith('--')) return rest[i + 1];
  const eq = rest.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  return fallback;
}
function flag(name) {
  return rest.includes(`--${name}`);
}
function pos() {
  const out = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i].startsWith('--')) {
      if (!rest[i].includes('=') && rest[i + 1] && !rest[i + 1].startsWith('--')) i++;
      continue;
    }
    out.push(rest[i]);
  }
  return out;
}

const C = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  b: (s) => `\x1b[1m${s}\x1b[0m`,
  g: (s) => `\x1b[32m${s}\x1b[0m`,
  r: (s) => `\x1b[31m${s}\x1b[0m`,
  y: (s) => `\x1b[33m${s}\x1b[0m`,
  c: (s) => `\x1b[36m${s}\x1b[0m`,
};

function bar(pct, width = 24) {
  const n = Math.round((Math.max(0, Math.min(100, pct)) / 100) * width);
  return `[${'#'.repeat(n)}${'.'.repeat(width - n)}] ${pct.toFixed(1)}%`;
}

function usage() {
  console.log(`
${C.b('psum')} — PS4 Update Manager

  psum list [--jb]                    firmware table
  psum info <version>                 jailbreak status for one firmware
  psum get <version> --link <url>     download a PUP (MD5 checked)
       [--kind sys|rec] [--md5 <hash>]
  psum files                          list ./downloads
  psum md5 <file>                     hash a local file
  psum send <file> --host <ip>        FTP upload to a jailbroken PS4
       [--port 2121] [--dir /] [--name PS4UPDATE.PUP]
  psum probe --host <ip>              test GoldHEN's FTP server
  psum ls --host <ip> [--dir /]       list a folder on the console
  psum scan [--subnet 192.168.1] [--limit 254]
  psum hosts                          print URLs to open on the PS4
`);
}

async function main() {
  switch (cmd) {
    case 'list':
    case 'ls-fw':
      return list();
    case 'info':
      return info(pos()[0]);
    case 'get':
    case 'download':
      return get(pos()[0]);
    case 'files':
      return files();
    case 'md5':
      return md5(pos()[0]);
    case 'import':
    case 'add':
      return importFile(pos()[0]);
    case 'send':
    case 'upload':
      return send(pos()[0]);
    case 'probe':
      return probe();
    case 'ls':
      return ls();
    case 'scan':
      return scan();
    case 'hosts':
      return hosts();
    case undefined:
    case '-h':
    case '--help':
    case 'help':
      return usage();
    default:
      console.error(`unknown command "${cmd}"`);
      usage();
      process.exit(1);
  }
}

function list() {
  const onlyJb = flag('jb') || flag('jailbreak');
  const rows = catalog.all().filter((f) => !onlyJb || f.jailbreak);
  const pad = (s, n) => String(s).padEnd(n);
  console.log(C.dim(`${pad('version', 9)}${pad('jailbreak', 11)}${pad('goldhen', 16)}chain`));
  for (const f of rows) {
    const jb = f.jailbreak ? C.g(pad('yes', 11)) : C.r(pad('no', 11));
    console.log(`${C.b(pad(f.version, 9))}${jb}${pad(f.goldhen || '—', 16)}${C.dim(f.chain || '')}`);
  }
  console.log(C.dim(`\njailbreak ceiling: ${catalog.kb().jailbreakMax} · source: ${catalog.meta().sources.archive}`));
}

function info(v) {
  if (!v) return usage();
  const fw = catalog.find(v);
  if (!fw) {
    console.error(`no firmware "${v}"`);
    process.exit(1);
  }
  const jb = catalog.jailbreakInfo(fw);
  console.log(`${C.b('Firmware ' + fw.version)}  ${jb.ok ? C.g('jailbreakable') : C.r('no public exploit')}`);
  if (fw.date) console.log(`  released   ${fw.date}`);
  if (fw.size) console.log(`  size       ~${fw.size} MB`);
  if (fw.sysMd5) console.log(`  SYS md5    ${fw.sysMd5}`);
  if (fw.recMd5) console.log(`  REC md5    ${fw.recMd5}`);
  if (jb.ok) {
    console.log(`  chain      ${jb.chain || '—'}`);
    console.log(`  goldhen    ${jb.goldhen || 'bundled with the host'}`);
    console.log(`  ceiling    do not update past ${jb.max}`);
  } else {
    console.log(`  ${jb.reason}`);
    console.log(`  ceiling    highest jailbreakable is ${jb.max}; a PS4 cannot be downgraded`);
  }
  if (fw.note) console.log(C.dim(`  note       ${fw.note}`));
  console.log(C.dim(`\n  ${catalog.meta().sources.archive}`));
}

async function get(v) {
  if (!v) return usage();
  const link = arg('link') || arg('source');
  const out = downloader.start({
    version: v,
    kind: arg('kind', 'sys'),
    md5: arg('md5'),
    source: link ? { type: /mega\.nz|mega\.co\.nz/.test(link) ? 'mega' : 'http', link } : null,
  });
  if (out.error) {
    console.error(C.r(out.error));
    process.exit(1);
  }
  const job = out.job;
  let lastLine = 0;
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (Date.now() - lastLine > 120 || ['done', 'error', 'cancelled'].includes(job.state)) {
        lastLine = Date.now();
        const label = job.state === 'downloading' ? C.c('downloading') : job.state;
        process.stdout.write(`\r${label} ${bar(job.percent)} ${downloader.humanSize(job.received)}/${downloader.humanSize(job.total)} ${job.speed ? downloader.humanSize(job.speed) + '/s' : ''}   `);
      }
      if (['done', 'error', 'cancelled'].includes(job.state)) {
        clearInterval(timer);
        process.stdout.write('\n');
        resolve();
      }
    }, 150);
  });
  if (job.state === 'done') {
    console.log(`${C.g('done')} ${job.file}${job.verified ? ' ' + C.g('md5 ok') : job.verified === null ? C.y(' no md5 to verify') : ''}`);
  } else {
    console.error(`${C.r(job.state)} ${job.error || ''}`);
    process.exit(1);
  }
}

function files() {
  const list = downloader.listFiles();
  if (!list.length) return console.log(C.dim('nothing in ./downloads yet'));
  for (const f of list) console.log(`${C.b(f.name.padEnd(34))} ${f.sizeHuman.padStart(8)}  ${C.dim(new Date(f.mtime).toISOString().slice(0, 16))}`);
}

async function importFile(file) {
  if (!file) return usage();
  try {
    const out = await importer.fromPath(file, { version: arg('version'), kind: arg('kind') });
    console.log(`${out.ok ? C.g('ok') : C.y('check warnings')}  ${out.name}`);
    console.log(`  version   ${out.version || C.r('unknown')} (${out.kind.toUpperCase()})${out.inferredFromHash ? C.dim(' matched by hash') : ''}`);
    console.log(`  size      ${out.sizeHuman}`);
    console.log(`  md5       ${out.md5}`);
    if (out.expectedMd5) console.log(`  expected  ${out.expectedMd5} ${out.verified ? C.g('match') : C.r('MISMATCH')}`);
    for (const w of out.warnings) console.log(C.y(`  ! ${w}`));
    console.log(C.dim(`\n  next: psum send ${out.name} --host <ps4-ip>   (or copy to USB as PS4/UPDATE/PS4UPDATE.PUP)`));
  } catch (e) {
    console.error(C.r(e.message));
    process.exit(1);
  }
}

async function md5(file) {
  if (!file) return usage();
  console.log(await downloader.md5File(file));
}

async function send(file) {
  const host = arg('host');
  if (!file || !host) return usage();
  console.log(`\n${C.b('sending')} ${file} → ${host}:${arg('port', psftp.DEFAULT_PORT)}`);
  let last = 0;
  try {
    const out = await psftp.upload({
      host,
      port: arg('port', psftp.DEFAULT_PORT),
      user: arg('user', 'anonymous'),
      password: arg('pass', ''),
      file,
      remoteDir: arg('dir', '/'),
      remoteName: arg('name'),
      onProgress: (j) => {
        if (Date.now() - last < 120) return;
        last = Date.now();
        process.stdout.write(`\r${bar(j.percent)} ${downloader.humanSize(j.bytes)}/${downloader.humanSize(j.total)}   `);
      },
    });
    process.stdout.write('\n');
    console.log(`${C.g('uploaded')} ${out.remotePath} in ${(out.elapsedMs / 1000).toFixed(1)}s`);
    console.log(C.dim('\nNow on the console: Settings → System Software Update (or Safe Mode → Update System Software)'));
    console.log(C.dim('Firmware is not installed by FTP itself; this just puts the file on the console.'));
  } catch (e) {
    process.stdout.write('\n');
    console.error(C.r(e.message));
    process.exit(1);
  }
}

async function probe() {
  const host = arg('host');
  if (!host) return usage();
  try {
    const r = await psftp.probe({ host, port: arg('port', psftp.DEFAULT_PORT), user: arg('user', 'anonymous'), password: arg('pass', '') });
    console.log(`${C.g('connected')} ${r.host} · pwd ${r.pwd}`);
    console.log('root:', r.entries.slice(0, 20).join('  '));
  } catch (e) {
    console.error(C.r(e.message));
    process.exit(1);
  }
}

async function ls() {
  const host = arg('host');
  if (!host) return usage();
  try {
    const r = await psftp.ls({ host, port: arg('port', psftp.DEFAULT_PORT), user: arg('user', 'anonymous'), password: arg('pass', ''), dir: arg('dir', '/') });
    console.log(C.dim(r.pwd));
    for (const e of r.entries) console.log(`${e.type === 2 ? 'd' : '-'} ${String(e.size).padStart(12)}  ${e.name}`);
  } catch (e) {
    console.error(C.r(e.message));
    process.exit(1);
  }
}

async function scan() {
  console.log(C.dim('scanning…'));
  const r = await discover.scan({ subnet: arg('subnet'), limit: arg('limit'), port: arg('port', 2121) });
  console.log(C.dim(`scanned ${r.scanned} hosts on ${r.subnet.join(', ')}`));
  if (!r.candidates.length) return console.log('nothing found — is the PS4 jailbroken and on the same network?');
  for (const c of r.candidates) console.log(`${C.b(c.ip.padEnd(16))} ${c.ftp ? C.g('ftp 2121 open') : ''} ${c.http ? C.y('http 80') : ''} ${c.mac || ''}`);
}

async function hosts() {
  const os = require('os');
  const port = process.env.PORT || 3000;
  console.log(C.b('\nOpen on the PS4 browser:'));
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets))
    for (const ni of nets[name] || [])
      if (ni.family === 'IPv4' && !ni.internal) console.log(`  ${C.c(`http://${ni.address}:${port}/host/`)}   ${C.dim('jailbreak host')}`);
  console.log(C.b('\nSend PUPs over http from the PS4 (after a download):'));
  for (const name of Object.keys(nets))
    for (const ni of nets[name] || [])
      if (ni.family === 'IPv4' && !ni.internal) console.log(`  ${C.c(`http://${ni.address}:${port}/downloads/`)}`);
  console.log('');
}

main().catch((e) => {
  console.error(C.r(e.stack || e.message));
  process.exit(1);
});
