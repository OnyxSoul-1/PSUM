// MEGA support (mail.ru / mega.nz links used by the firmware archive).
// The archive mostly serves folders, not single files, so we resolve the folder
// and pick the PS4UPDATE.PUP that matches the requested version.

const { Storage } = require('megajs');

function parseLink(link) {
  const url = new URL(String(link).trim());
  if (!/^(mega\.nz|mega\.co\.nz)$/.test(url.hostname)) {
    throw new Error(`Not a MEGA link: ${url.hostname}`);
  }
  const hash = decodeURIComponent(url.hash.replace(/^#/, ''));
  const isFolder = /\/folder\//.test(url.pathname) || hash.startsWith('F!');
  const id = url.pathname.split('/').filter(Boolean).pop();
  const key = hash.replace(/^F?!/, '').split('/')[0];
  if (!id || !key) throw new Error('MEGA link is missing its id/key part.');
  return { id, key, isFolder, url: url.toString() };
}

function openStorage(link) {
  const { id, key } = parseLink(link);
  return new Promise((resolve, reject) => {
    const storage = Storage.fromJSON({
      downloadId: id,
      key,
      directory: true,
      options: {
        autoload: true,
        autologin: false,
        keepalive: false,
      },
    });
    storage.once('ready', () => resolve(storage));
    storage.once('error', reject);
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
