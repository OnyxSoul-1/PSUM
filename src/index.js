// PSUM API + static server.
// Serves the PSUM UI, the bundled WebKitty jailbreak host, the download folder
// (so the PS4 can pull a PUP over its own network) and the JSON API.

const express = require('express');
const path = require('path');
const fs = require('fs');
const os = require('os');

const catalog = require('./catalog');
const downloader = require('./downloader');
const psftp = require('./psftp');
const discover = require('./discover');
const importer = require('./importer');
const { compare } = require('./semver');

const ROOT = path.join(__dirname, '..');
const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));

// ---------- helpers ----------
function lanUrls() {
  const urls = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const ni of nets[name] || []) {
      if (ni.family === 'IPv4' && !ni.internal) urls.push({ interface: name, ip: ni.address, url: `http://${ni.address}:${PORT}` });
    }
  }
  return urls;
}

function fwView(fw, latest) {
  // NOTE: fw comes from data/firmware.json, which carries optional extras like
  // `guide`; spread first so those survive. Do not rebuild this object field by field.
  return {
    ...fw,
    status: catalog.status(fw, latest),
    jailbreakInfo: catalog.jailbreakInfo(fw),
  };
}

// live "what is the newest PUP Sony serves" – best effort, never blocks a request for long
let latestCache = { value: null, at: 0 };
async function latestFromPsn() {
  if (Date.now() - latestCache.at < 60 * 60 * 1000) return latestCache.value;
  try {
    const url = catalog.meta().psn.updatelist.replace('{TITLEID}', 'CUSA00001');
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'user-agent': 'PSUM' } });
    clearTimeout(t);
    if (!res.ok) return latestCache.value;
    const xml = await res.text();
    const m = xml.match(/<SYSTEM_VER>([0-9A-Fa-f]{8})<\/SYSTEM_VER>/);
    if (m) latestCache = { value: parseSystemVer(m[1]), at: Date.now() };
  } catch {
    /* offline is fine, we fall back to the catalogue */
  }
  return latestCache.value;
}

// SYSTEM_VER is the version in hex, e.g. 0E020000 -> 14.02
function parseSystemVer(hex) {
  const major = parseInt(hex.slice(0, 2), 16);
  const minor = parseInt(hex.slice(2, 4), 16);
  return `${major}.${String(minor).padStart(2, '0')}`;
}

// ---------- API ----------
const api = express.Router();

api.get('/health', (req, res) => {
  res.json({
    ok: true,
    name: 'PSUM',
    version: require('../package.json').version,
    downloads: downloader.DOWNLOAD_DIR,
    now: new Date().toISOString(),
  });
});

api.get('/meta', async (req, res) => {
  const meta = catalog.meta();
  const latest = await latestFromPsn();
  res.json({
    ...meta,
    latestFromPsn: latest,
    jailbreakMax: catalog.kb().jailbreakMax,
    lanUrls: lanUrls(),
    downloadDir: downloader.DOWNLOAD_DIR,
    hostUrl: `/host/`,
  });
});

api.get('/firmwares', async (req, res) => {
  const latest = await latestFromPsn();
  const q = (req.query.q || '').toString().trim().toLowerCase();
  const onlyJb = req.query.jailbreak === '1' || req.query.jailbreak === 'true';
  let list = catalog.all().map((f) => fwView(f, latest));
  if (q) list = list.filter((f) => f.version.includes(q) || (f.chain || '').toLowerCase().includes(q));
  if (onlyJb) list = list.filter((f) => f.jailbreak);
  res.json({ latestFromPsn: latest, count: list.length, firmwares: list });
});

api.get('/firmwares/:version', async (req, res) => {
  const fw = catalog.find(req.params.version);
  if (!fw) return res.status(404).json({ error: `No firmware "${req.params.version}"` });
  const latest = await latestFromPsn();
  res.json(fwView(fw, latest));
});

// Route a firmware to somewhere it can actually be downloaded from.
api.get('/firmwares/:version/where', async (req, res) => {
  const fw = catalog.find(req.params.version);
  if (!fw) return res.status(404).json({ error: `No firmware "${req.params.version}"` });
  const latest = await latestFromPsn();
  const sources = [];
  if (fw.sysUrl) {
    sources.push({
      kind: 'archive',
      label: `Direct ${fw.version} SYS PUP (archived official file)`,
      note: `Historical SYS file; verify its MD5 before use${fw.sysMd5 ? ` (${fw.sysMd5})` : ''}. Do not use REC for a normal update.`,
      page: fw.sysUrl,
    });
  }
  if (latest && compare(fw.version, latest) === 0) {
    sources.push(
      {
        kind: 'sony',
        label: 'Official PlayStation servers (latest only)',
        note: 'Sony only publishes the newest PUP. This URL is only good while this is the newest version.',
        page: 'https://www.playstation.com/en-us/support/hardware/ps4/system-software/',
      }
    );
  }
  sources.push({
    kind: 'archive',
    label: 'Darthsternie firmware archive',
    note: 'Full MEGA mirror; newest first. Open the page and pick the version row (MEGA "file" links are supported by PSUM directly).',
    page: catalog.meta().sources.archive,
  });
  sources.push({
    kind: 'archive',
    label: 'DKS firmware list',
    note: 'Retail / recovery / testkit / devkit lists with MD5 hashes.',
    page: 'https://darksoftware.xyz/PS4/FWlist',
  });
  res.json({
    version: fw.version,
    kindHint: 'sys',
    md5: fw.sysMd5,
    recMd5: fw.recMd5,
    sizeMbApprox: fw.size,
    sources,
    verified: Boolean(fw.sysMd5),
    note: fw.note || '',
  });
});

// downloads
api.get('/downloads', (req, res) => {
  res.json({ files: downloader.listFiles(), jobs: downloader.listJobs() });
});

api.get('/downloads/jobs', (req, res) => {
  const id = req.query.id;
  if (id) {
    const job = downloader.getJob(id.toString());
    if (!job) return res.status(404).json({ error: 'No such job' });
    return res.json(job);
  }
  res.json({ jobs: downloader.listJobs() });
});

api.post('/downloads', (req, res) => {
  const { version, kind, source, md5 } = req.body || {};
  if (!version) return res.status(400).json({ error: 'version is required' });
  const out = downloader.start({ version, kind, source, md5 });
  if (out.error) return res.status(400).json({ error: out.error });
  const job = out.job;
  // surface a hint for mega-shares that only contain archives, etc.
  res.status(202).json({ job, poll: `/api/downloads/jobs?id=${job.id}` });
});

api.delete('/downloads/jobs/:id', (req, res) => {
  const ok = downloader.cancel(req.params.id);
  if (!ok) return res.status(400).json({ error: 'Job is not cancellable or does not exist' });
  res.json({ ok });
});

// serve finished/failed downloads as static files
app.use('/downloads', express.static(downloader.DOWNLOAD_DIR, { fallthrough: true }));

// Minimal multipart/form-data reader for one file part. The browser's File upload
// arrives as multipart; we accept either that or a raw body (curl --data-binary).
async function readUploadedFile(req) {
  const ctype = String(req.headers['content-type'] || '');
  const boundaryMatch = ctype.match(/boundary=(?:"([^"]+)"|([^;]+))/i);
  if (!ctype.startsWith('multipart/form-data') || !boundaryMatch) return null;

  const boundary = Buffer.from(`--${boundaryMatch[1] || boundaryMatch[2]}`);
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);

  const start = body.indexOf(boundary);
  if (start === -1) throw new Error('Malformed upload: no multipart boundary found.');
  const headerEnd = body.indexOf('\r\n\r\n', start);
  if (headerEnd === -1) throw new Error('Malformed upload: no part headers.');
  const partHeaders = body.subarray(start, headerEnd).toString('latin1');
  // the part must be a file field
  if (!/name="[^"]*"/i.test(partHeaders)) throw new Error('Malformed upload: no file field.');
  const dataStart = headerEnd + 4;
  const end = body.indexOf(Buffer.from(`\r\n--${boundaryMatch[1] || boundaryMatch[2]}`), dataStart);
  const dataEnd = end === -1 ? body.length : end;
  const filenameMatch = partHeaders.match(/filename="([^"]*)"/i);
  return {
    buffer: body.subarray(dataStart, dataEnd),
    filename: filenameMatch ? filenameMatch[1] : null,
  };
}

// ---------- importing a PUP you already have ----------
// Raw-body upload: PUT/POST /api/import?version=14.00&kind=sys with the file as
// the entire request body. Works from the web UI (fetch + File), from curl:
//   curl --data-binary @PS4UPDATE.PUP "http://localhost:3000/api/import?version=14.00&kind=sys"
// and from a phone on the same network.
api.post('/import', async (req, res) => {
  const declared = parseInt(req.headers['content-length'] || '0', 10);
  if (declared && declared > 4 * 1024 * 1024 * 1024) {
    return res.status(413).json({ error: 'File is larger than 4 GB — that is not a PS4 PUP.' });
  }
  const version = (req.query.version || '').toString().trim() || null;
  const kind = (req.query.kind || '').toString() === 'rec' ? 'rec' : 'sys';
  try {
    const multipart = await readUploadedFile(req);
    if (multipart) {
      if (!multipart.buffer.length) return res.status(400).json({ error: 'The uploaded part was empty.' });
      const out = await importer.fromStream(require('stream').Readable.from(multipart.buffer), {
        version,
        kind,
        filename: multipart.filename || (req.headers['x-filename'] || null),
      });
      return res.status(201).json(out);
    }
    // not multipart: treat the request itself as the file bytes
    const filename = (req.headers['x-filename'] || req.query.filename || '').toString() || null;
    const out = await importer.fromStream(req, { version, kind, filename });
    res.status(201).json(out);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Import a file that is already on this machine (USB stick, Downloads folder, external drive).
api.post('/import/path', async (req, res) => {
  const { path: sourcePath, version, kind } = req.body || {};
  try {
    const out = await importer.fromPath(sourcePath, { version, kind });
    res.status(201).json(out);
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// Check a file without importing it (pure MD5 -> catalogue lookup).
api.post('/import/check', async (req, res) => {
  const { path: sourcePath, md5 } = req.body || {};
  try {
    let hash = md5;
    if (!hash && sourcePath) hash = await importer.md5File(sourcePath);
    if (!hash) return res.status(400).json({ error: 'Send { path } or { md5 }' });
    const match = importer.findByMd5(hash);
    res.json({ md5: String(hash).toLowerCase(), match, known: Boolean(match) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

api.get('/files/:name/md5', async (req, res) => {
  const name = path.basename(req.params.name);
  const p = path.join(downloader.DOWNLOAD_DIR, name);
  if (!fs.existsSync(p)) return res.status(404).json({ error: 'No such file' });
  res.json({ name, md5: await downloader.md5File(p) });
});

// console (PS4) delivery
api.post('/ps4/probe', async (req, res) => {
  const { host, port, user, password } = req.body || {};
  try {
    res.json(await psftp.probe({ host, port, user, password }));
  } catch (e) {
    res.status(502).json({ error: e.message, hint: e.ftpHint || null });
  }
});

api.post('/ps4/ls', async (req, res) => {
  const { host, port, user, password, dir } = req.body || {};
  try {
    res.json(await psftp.ls({ host, port, user, password, dir }));
  } catch (e) {
    res.status(502).json({ error: e.message, hint: e.ftpHint || null });
  }
});

api.post('/ps4/upload', async (req, res) => {
  const { host, port, user, password, remoteDir, file, remoteName } = req.body || {};
  let localFile = file;
  if (!localFile) return res.status(400).json({ error: 'file is required (path inside ./downloads, or absolute path)' });
  if (!path.isAbsolute(localFile)) localFile = path.join(downloader.DOWNLOAD_DIR, path.basename(localFile));
  if (!fs.existsSync(localFile)) return res.status(404).json({ error: `Local file not found: ${localFile}` });

  try {
    const out = await psftp.upload({
      host,
      port,
      user,
      password,
      file: localFile,
      remoteDir: remoteDir || '/',
      remoteName: remoteName || path.basename(localFile),
    });
    res.json(out);
  } catch (e) {
    res.status(502).json({ error: e.message, hint: e.ftpHint || null });
  }
});

api.get('/ps4/scan', async (req, res) => {
  try {
    res.json(await discover.scan({ subnet: req.query.subnet, limit: req.query.limit, port: req.query.port }));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

api.get('/ps4/name', async (req, res) => {
  const ip = (req.query.ip || '').toString().trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return res.status(400).json({ error: 'Pass ?ip=192.168.1.50' });
  try {
    res.json(await discover.nameHost(ip));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// honest safety data for the UI: what the console check should warn about
api.get('/safety/:version', async (req, res) => {
  const fw = catalog.find(req.params.version);
  if (!fw) return res.status(404).json({ error: `No firmware "${req.params.version}"` });
  const latest = await latestFromPsn();
  const max = catalog.kb().jailbreakMax;
  const warnings = [];
  if (!fw.jailbreak) warnings.push(`No public jailbreak for ${fw.version}. Updating to it removes homebrew access.`);
  if (latest && compare(fw.version, latest) > 0) warnings.push(`${fw.version} is newer than what Sony serves (${latest}). Double-check the source.`);
  if (!fw.sysMd5) warnings.push('No known MD5 for this firmware in the catalogue — verify the hash from the archive page before flashing.');
  res.json({
    version: fw.version,
    jailbreak: fw.jailbreak,
    max,
    latest,
    canInstallFromLowerVersion: true,
    canDowngrade: false,
    recommendedAction:
      compare(fw.version, max) > 0
        ? 'staying on a lower firmware is better'
        : compare(fw.version, max) === 0
        ? 'this is the ceiling; block updates'
        : 'fine, but newer PUP will be offered by Sony forever',
    warnings,
  });
});

app.use('/api', api);

// ---------- static ----------
app.use('/host', express.static(path.join(ROOT, 'public', 'host')));
app.use(express.static(path.join(ROOT, 'public')));

app.get('/downloads/*name', (req, res) => {
  // express 5 wildcard fallback for nested names
  const name = path.basename(req.params.name || '');
  const p = path.join(downloader.DOWNLOAD_DIR, name);
  if (fs.existsSync(p)) return res.download(p);
  res.status(404).send('not found');
});

const server = app.listen(PORT, HOST, () => {
  console.log('');
  console.log('  PSUM - PS4 Update Manager');
  console.log(`  local:   http://localhost:${PORT}`);
  for (const u of lanUrls()) console.log(`  LAN:     ${u.url}   (${u.interface})`);
  console.log(`  console: ${lanUrls()[0] ? lanUrls()[0].url + '/host/' : `http://<this-pc-ip>:${PORT}/host/`}   <- open this in the PS4 browser`);
  console.log(`  files:   ${downloader.DOWNLOAD_DIR}`);
  console.log('');
});

module.exports = { app, server, parseSystemVer };
