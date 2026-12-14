// MEGA support (the firmware archive serves both file links and folder links).
//
// megajs has one sharp edge: its Storage/AES is a *folder* primitive and it
// throws "Wrong key length. Key must be 128bit." when handed the 32-byte key of
// a single-file link. So file links go through megajs' file() API, and folder
// links go through Storage. Both are normalised into "a list of candidate files".

const { Storage, file: megaFile } = require('megajs');

function keyBytes(key) {
  return Buffer.from(String(key).replace(/-/g, '+').replace(/_/g, '/'), 'base64').length;
}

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

  const legacy = url.hash.match(/^#!([^!]+)!([^!/?]+)/);
  const hash = decodeURIComponent(url.hash.replace(/^#/, ''));
  const isFolder = /\/folder\//.test(url.pathname) || hash.startsWith('F!');
  const id = legacy ? legacy[1] : url.pathname.split('/').filter(Boolean).pop();
  const key = legacy ? legacy[2] : hash.replace(/^F?!/, '').split('/')[0];

  if (!id) {
    throw new Error('MEGA link is missing the share id. It must look like https://mega.nz/file/XXXXXXXX#<43-char-key> — copy the whole link again.');
  }
  if (!key) {
    throw new Error('MEGA link has no key: everything after the "#" is missing. Copy the full link from MEGA (the key is ~43 characters).');
  }
  const bytes = keyBytes(key);
  if (bytes < MIN_KEY_BYTES || bytes > MAX_KEY_BYTES) {
    throw new Error(
      `MEGA link key is cut off (${key.length} characters, decodes to ${bytes} bytes; a real MEGA key is 22–43 characters). ` +
        'Copy the link again from the archive, in full, starting at https://mega.nz/'
    );
  }
  return { id, key, isFolder, url: url.toString() };
}

function translateMegaError(err) {
  const msg = String((err && err.message) || err);
  if (/^MEGA: timed out/i.test(msg) || /ECONNRESET|ENOTFOUND|ECONNREFUSED|EAI_AGAIN/i.test(msg)) {
    return new Error(
      'Could not reach MEGA from this machine. That is a network problem, not a link problem: MEGA is blocked by this network (some ISPs and offices reset the connection), or DNS/firewall is in the way. ' +
        'Try a different network, a VPN, or use a direct http(s) mirror for the PUP. ' +
        `(${msg})`
    );
  }
  if (/Wrong key length/i.test(msg)) {
    return new Error(
      'MEGA rejected that link: its key is not usable. Copy the complete link again (https://mega.nz/… followed by #… about 43 characters), or use a direct http(s) mirror. ' +
        `(megajs said: ${msg})`
    );
  }
  if (/ENOENT -2|ETIMEDOUT|EAGAIN|rate limit/i.test(msg)) {
    return new Error(`MEGA is not answering properly (${msg}). MEGA rate-limits bursts; wait a minute and retry, or use a direct http(s) mirror instead.`);
  }
  return err instanceof Error ? err : new Error(msg);
}

// Resolve any MEGA link into one file object that exposes { name, size, download() }.
// For single-file links that is the link itself; for folder links the matching
// PS4UPDATE.PUP (or the only PUP) inside it.
async function resolve(link, version, log = () => {}) {
  const parsed = parseLink(link);

  if (!parsed.isFolder) {
    log('MEGA: single-file link');
    const f = megaFile(parsed.url);
    await new Promise((resolve, reject) => {
      f.once('ready', resolve);
      f.once('error', (e) => reject(translateMegaError(e)));
      setTimeout(() => reject(new Error('MEGA: timed out resolving the file link')), 30_000).unref();
    });
    return { kind: 'file', file: f, close: async () => {} };
  }

  const storage = new Promise((resolve, reject) => {
    let s;
    try {
      s = Storage.fromJSON({
        downloadId: parsed.id,
        key: parsed.key,
        directory: true,
        options: { autoload: true, autologin: false, keepalive: false },
      });
    } catch (err) {
      return reject(translateMegaError(err));
    }
    s.once('ready', () => resolve(s));
    s.once('error', (e) => reject(translateMegaError(e)));
    setTimeout(() => reject(new Error('MEGA: timed out resolving the folder link')), 30_000).unref();
  });

  const st = await storage;
  const files = walk(st.root);
  const pups = files.filter((f) => /\.pup$/i.test(f.name) || /PS4UPDATE/i.test(f.name));
  log(`MEGA: folder has ${files.length} file(s), ${pups.length} PUP file(s)`);

  const close = async () => {
    try {
      st.close();
    } catch {
      /* ignore */
    }
  };

  if (!pups.length) {
    const any = files.find((f) => /\.(zip|7z|rar)$/i.test(f.name)) || files[0];
    if (!any) {
      await close();
      throw new Error('MEGA: that folder is empty or unreadable.');
    }
    return { kind: 'folder', file: any, all: files, close };
  }
  const wanted = versionFromName(version) || version;
  const strip = (v) => String(v || '').replace(/^0+/, '');
  const match =
    pups.find((f) => strip(versionFromName(f.name)) === strip(wanted)) ||
    pups.find((f) => f.name.toUpperCase() === 'PS4UPDATE.PUP') ||
    pups[0];
  return { kind: 'folder', file: match, all: files, close };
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

// Stream a resolved file into a write stream, reporting progress.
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

module.exports = { parseLink, resolve, stream, versionFromName, keyBytes };
