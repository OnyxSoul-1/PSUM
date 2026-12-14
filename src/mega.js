// MEGA support (mail.ru / mega.nz links used by the firmware archive).
// The archive mostly serves folders, not single files, so we resolve the folder
// and pick the PS4UPDATE.PUP that matches the requested version.

const { Storage } = require('megajs');

// MEGA keys are 32 random bytes, base64url-encoded -> 43 characters usually.
// A short/absent key is what megajs reports as "Wrong key length. Key must be 128bit."
function keyBytes(key) {
  return Buffer.from(String(key).replace(/-/g, '+').replace(/_/g, '/'), 'base64').length;
}

// MEGA hands out about 32 bytes of key material for files and 16 bytes for
// folder links (the folder key is a shorter AES key). Accept anything in that
// range; reject only keys that are clearly truncated or nonsense.
const MIN_KEY_BYTES = 16;
const MAX_KEY_BYTES = 32;

function parseLink(link) {
  const raw = String(link || '').trim();
  if (!raw) throw new Error('No MEGA link given.');
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(
      'That does not look like a URL. A MEGA link looks like https://mega.nz/file/XXXXXXXX#longkey or https://mega.nz/folder/XXXXXXXX#longkey'
    );
  }
  if (!/^(mega\.nz|mega\.co\.nz)$/.test(url.hostname)) {
    throw new Error(`Not a MEGA link: ${url.hostname}. PSUM can download http(s) URLs directly, but MEGA links must be on mega.nz / mega.co.nz.`);
  }
  // support the old #!id!key format as well as /file/id#key and /folder/id#key
  const legacy = url.hash.match(/^#!([^!]+)!([^!/?]+)/);
  const hash = decodeURIComponent(url.hash.replace(/^#/, ''));
  const isFolder = /\/folder\//.test(url.pathname) || hash.startsWith('F!') || raw.includes('/folder/');
  const id = legacy ? legacy[1] : url.pathname.split('/').filter(Boolean).pop();
  const key = legacy ? legacy[2] : hash.replace(/^F?!/, '').split('/')[0];

  if (!id) {
    throw new Error(
      'MEGA link is missing the share id. It must look like https://mega.nz/file/XXXXXXXX#<43-char-key> — copy the whole link again.'
    );
  }
  if (!key) {
    throw new Error(
      `MEGA link has no key: everything after the "#" is missing. Copy the full link from MEGA (the key is ~43 characters).`
    );
  }
  const bytes = keyBytes(key);
  if (bytes < MIN_KEY_BYTES || bytes > MAX_KEY_BYTES) {
    throw new Error(
      `MEGA link key is cut off (${key.length} characters, decodes to ${bytes} bytes; a real MEGA key is 22–43 characters). ` +
        'That is exactly what megajs reports as "Wrong key length. Key must be 128bit." — copy the link again from the archive, in full, starting at https://mega.nz/'
    );
  }
  return { id, key, isFolder, url: url.toString() };
}

function translateMegaError(err) {
  const msg = String((err && err.message) || err);
  if (/Wrong key length/i.test(msg)) {
    return new Error(
      'The MEGA link was cut off or mangled — its key is not the right size. Copy the complete link again from the archive page (it starts with https://mega.nz/ and ends with #... about 43 characters). ' +
        `(megajs said: ${msg})`
    );
  }
  if (/ENOENT -2|ETIMEDOUT|EAGAIN|rate limit/i.test(msg)) {
    return new Error(`MEGA is not answering properly (${msg}). MEGA rate-limits bursts; wait a minute and retry, or use a direct http(s) mirror instead.`);
  }
  return err instanceof Error ? err : new Error(msg);
}

function openStorage(link) {
  const { id, key } = parseLink(link);
  return new Promise((resolve, reject) => {
    let storage;
    try {
      storage = Storage.fromJSON({
      downloadId: id,
      key,
      directory: true,
        options: {
          autoload: true,
          autologin: false,
          keepalive: false,
        },
      });
    } catch (err) {
      return reject(translateMegaError(err));
    }
    storage.once('ready', () => resolve(storage));
    storage.once('error', (e) => reject(translateMegaError(e)));
    // safety net: mega sometimes stays silent on bad links
    setTimeout(() => reject(new Error('MEGA: timed out resolving link')), 30_000).unref();
  });
}

function walk(node, out = []) {
  for (const child of Object.values(node.children || {})) {
    if (child.directory) walk(child, out);
    else out.push(child);
  }
  return out;
}

function versionFromName(name) {
  const m = String(name).match(/(\d{1,2}\.\d{2})/);
  return m ? m[1] : null;
}

// Resolve a MEGA link into the best .pup candidate for a firmware version.
async function resolve(link, version, log = () => {}) {
  const storage = await openStorage(link);
  try {
    const files = walk(storage.root);
    const pups = files.filter((f) => /\.pup$/i.test(f.name) || /PS4UPDATE/i.test(f.name));
    log(`MEGA: ${files.length} file(s), ${pups.length} PUP file(s) in share`);

    if (!pups.length) {
      // Folder shares sometimes hold zips or a single arbitrary file.
      const any = files.find((f) => /\.(zip|7z|rar)$/i.test(f.name)) || files[0];
      if (!any) throw new Error('MEGA: share is empty or unreadable.');
      return { storage, file: any, all: files };
    }
    const wanted = versionFromName(version) || version;
    const match =
      pups.find((f) => (versionFromName(f.name) || '').replace(/^0+/, '') === String(wanted).replace(/^0+/, '')) ||
      pups.find((f) => f.name.toUpperCase() === 'PS4UPDATE.PUP') ||
      pups[0];
    return { storage, file: match, all: files };
  } catch (err) {
    storage.close();
    throw err;
  }
}

// Stream a resolved MEGA file into a write stream, reporting progress.
function stream(file, writeStream, onProgress = () => {}, signal) {
  return new Promise((resolve, reject) => {
    let last = 0;
    const total = file.size;
    const download = file.download();
    download.on('data', (chunk) => {
      last += chunk.length;
      onProgress(last, total);
    });
    download.on('error', reject);
    download.once('end', () => resolve(last));
    download.pipe(writeStream);
    writeStream.once('error', reject);
    if (signal) {
      if (signal.aborted) return download.destroy(new Error('cancelled'));
      signal.addEventListener('abort', () => download.destroy(new Error('cancelled')), { once: true });
    }
  });
}

module.exports = { parseLink, resolve, stream, versionFromName };
