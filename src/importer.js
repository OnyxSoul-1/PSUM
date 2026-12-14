// Local PUP import. Instead of a network download, take a file the user already
// has (a USB stick, another PC, a phone) and register it in ./downloads:
// hash it, match it against the catalogue, name it canonically.
//
// Two entry points:
//   fromStream(readable, {version, kind, filename})  <- browser upload / curl
//   fromPath(absolutePath, {version, kind})          <- file already on this machine

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const catalog = require('./catalog');
const { humanSize } = require('./downloader');

const DOWNLOAD_DIR = path.join(__dirname, '..', 'downloads');
const MIN_PLAUSIBLE_SIZE = 300 * 1024 * 1024; // a real PS4 PUP is ~400MB 'sys' / ~1GB 'rec'
const MAX_SIZE = 4 * 1024 * 1024 * 1024;

function ensureDir() {
  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
}

function sanitizeName(name, fallback) {
  const base = path.basename(String(name || fallback || 'PS4UPDATE.PUP')).replace(/[^\w.\-]+/g, '_');
  return /\.pup$/i.test(base) ? base : `${base}.PUP`;
}

function canonicalName(version, kind) {
  const label = kind === 'rec' ? 'REC' : 'SYS';
  return `PS4UPDATE_${version}_${label}.PUP`;
}

function md5File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5');
    fs.createReadStream(file)
      .on('data', (c) => hash.update(c))
      .once('error', reject)
      .once('end', () => resolve(hash.digest('hex')));
  });
}

// Find which catalogue entry a hash belongs to (either SYS or REC).
function findByMd5(md5) {
  const h = String(md5 || '').toLowerCase();
  if (!h) return null;
  for (const fw of catalog.all()) {
    if (fw.sysMd5 && fw.sysMd5.toLowerCase() === h) return { version: fw.version, kind: 'sys' };
    if (fw.recMd5 && fw.recMd5.toLowerCase() === h) return { version: fw.version, kind: 'rec' };
  }
  return null;
}

function expectedMd5(version, kind) {
  const fw = version ? catalog.find(version) : null;
  if (!fw) return null;
  const h = kind === 'rec' ? fw.recMd5 : fw.sysMd5;
  return h ? h.toLowerCase() : null;
}

// Shared finish: verify, decide the final name, move into place, report.
async function finalize(tmpFile, { version, kind, filename, originalName }) {
  const size = fs.statSync(tmpFile).size;
  if (!size) {
    fs.unlinkSync(tmpFile);
    throw new Error('The file is empty.');
  }
  if (size > MAX_SIZE) {
    fs.unlinkSync(tmpFile);
    throw new Error(`That file is ${humanSize(size)} — too big to be a PS4 PUP.`);
  }

  const md5 = await md5File(tmpFile);
  const inferred = findByMd5(md5);
  const resolvedVersion = version ? catalog.normalize(version) : inferred ? inferred.version : null;
  const resolvedKind = kind || (inferred ? inferred.kind : 'sys');

  if (version && !catalog.find(version)) {
    // The user typed something we don't know; still let the file through but say so.
  }

  const fw = resolvedVersion ? catalog.find(resolvedVersion) : null;
  const expected = expectedMd5(resolvedVersion, resolvedKind);
  const verified = expected ? expected === md5 : null;

  const warnings = [];
  if (size < MIN_PLAUSIBLE_SIZE) warnings.push(`Only ${humanSize(size)} — a normal PS4 PUP is 400 MB or more. This may be a patch, a partial download, or not a PUP at all.`);
  if (fw && !expected) warnings.push(`No ${resolvedKind.toUpperCase()} MD5 on record for ${fw.version}, so the hash could not be checked. Cross-check it on the archive page if it matters.`);
  if (!fw) warnings.push('Version unknown: PSUM could not match the hash against the catalogue. Set the version by hand before flashing.');
  if (fw && expected && verified === false) warnings.push(`MD5 does NOT match ${fw.version} ${resolvedKind.toUpperCase()}. Do not flash this file — it is either corrupt or a different build.`);

  const name = resolvedVersion ? canonicalName(resolvedVersion, resolvedKind) : sanitizeName(originalName || filename, 'PS4UPDATE.PUP');
  const dest = path.join(DOWNLOAD_DIR, name);
  if (path.resolve(tmpFile) !== path.resolve(dest)) {
    fs.renameSync(tmpFile, dest);
  }

  return {
    ok: verified !== false,
    name,
    file: dest,
    size,
    sizeHuman: humanSize(size),
    md5,
    expectedMd5: expected,
    verified,
    version: resolvedVersion,
    kind: resolvedKind,
    inferredFromHash: Boolean(!version && inferred),
    warnings,
  };
}

/** Import from an incoming request body / any readable stream. */
async function fromStream(readable, { version, kind, filename } = {}) {
  ensureDir();
  const tmp = path.join(DOWNLOAD_DIR, `.import-${Date.now()}-${Math.random().toString(36).slice(2)}.part`);
  try {
    await pipeline(readable, fs.createWriteStream(tmp));
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
    throw new Error(`Upload failed: ${err.message}`);
  }
  return finalize(tmp, { version, kind, filename, originalName: filename });
}

/** Import a file that already exists on this machine. */
async function fromPath(sourcePath, { version, kind } = {}) {
  if (!sourcePath) throw new Error('A file path is required.');
  if (!path.isAbsolute(sourcePath)) throw new Error(`Give an absolute path (e.g. /home/me/PS4UPDATE.PUP or C:\\\\Users\\\\me\\\\PS4UPDATE.PUP); got "${sourcePath}".`);
  if (!fs.existsSync(sourcePath)) throw new Error(`No such file: ${sourcePath}`);
  const st = fs.statSync(sourcePath);
  if (!st.isFile()) throw new Error('That path is a folder, not a file.');

  ensureDir();
  const tmp = path.join(DOWNLOAD_DIR, `.import-${Date.now()}-${Math.random().toString(36).slice(2)}.part`);
  await pipeline(fs.createReadStream(sourcePath), fs.createWriteStream(tmp));
  return finalize(tmp, { version, kind, originalName: path.basename(sourcePath) });
}

module.exports = { fromStream, fromPath, findByMd5, md5File, canonicalName };
