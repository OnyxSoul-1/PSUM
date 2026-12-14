// FTP delivery to a jailbroken PS4 (GoldHEN FTP server, default port 2121).
// Uses basic-ftp. Uploads the PUP, then checks what landed on the console.

const path = require('path');
const fs = require('fs');
const { Client, FTPError } = require('basic-ftp');

const DEFAULT_PORT = 2121;

function makeClient() {
  const client = new Client(60_000);
  client.ftp.verbose = false;
  return client;
}

function normHost(host) {
  return String(host || '')
    .trim()
    .replace(/^ftps?:\/\//i, '')
    .replace(/\/.*$/, '');
}

/**
 * Upload a local file to the PS4.
 * opts: { host, port, user='anonymous', password='', remoteDir='/', file, onProgress(job) }
 * Returns { ok, remotePath, bytes, elapsedMs, listing }
 */
async function upload(opts) {
  const { file, onProgress = () => {} } = opts || {};
  if (!file || !fs.existsSync(file)) throw new Error(`Local file not found: ${file}`);
  const host = normHost(opts.host);
  if (!host) throw new Error('PS4 IP/host is required.');

  const port = parseInt(opts.port || DEFAULT_PORT, 10);
  const client = makeClient();
  const job = {
    host,
    port,
    file,
    name: path.basename(file),
    bytes: 0,
    total: fs.statSync(file).size,
    percent: 0,
    state: 'connecting',
    error: null,
  };

  client.trackProgress((info) => {
    job.bytes = info.bytesOverall;
    job.percent = job.total ? Math.min(100, Math.round((info.bytesOverall / job.total) * 1000) / 10) : 0;
    onProgress(job);
  });

  try {
    await client.access({
      host,
      port,
      user: opts.user || 'anonymous',
      password: opts.password || '',
      secure: false,
    });
    job.state = 'uploading';
    onProgress(job);

    const remoteDir = opts.remoteDir || '/';
    await client.ensureDir(remoteDir);
    const remoteName = opts.remoteName || path.basename(file);
    const remotePath = path.posix.join(remoteDir.replace(/\\/g, '/'), remoteName);

    const uploadStart = Date.now();
    await client.uploadFrom(file, remoteName);
    job.state = 'done';
    job.percent = 100;
    job.bytes = job.total;

    let listing = null;
    try {
      listing = await client.list();
    } catch {
      /* listing is a nice-to-have */
    }
    onProgress(job);
    return {
      ok: true,
      remotePath,
      bytes: job.total,
      elapsedMs: Date.now() - uploadStart,
      listing: (listing || []).map((e) => ({ name: e.name, size: e.size, type: e.type, rawModifiedAt: e.rawModifiedAt })),
    };
  } catch (err) {
    job.state = 'error';
    job.error = err instanceof FTPError ? `${err.code} ${err.message}` : err.message;
    onProgress(job);
    const hint = ftpHint(err);
    const e = new Error(job.error + (hint ? `\n${hint}` : ''));
    e.ftpHint = hint || null;
    throw e;
  } finally {
    try {
      client.close();
    } catch {
      /* ignore */
    }
  }
}

// Quick connectivity probe: connect, list root, disconnect.
async function probe({ host, port, user, password }) {
  const h = normHost(host);
  if (!h) throw new Error('PS4 IP/host is required.');
  const client = makeClient();
  try {
    await client.access({ host: h, port: parseInt(port || DEFAULT_PORT, 10), user: user || 'anonymous', password: password || '', secure: false });
    const root = await client.list();
    const dir = await client.pwd();
    client.close();
    return { ok: true, host: h, pwd: dir, entries: root.map((e) => e.name) };
  } catch (err) {
    try {
      client.close();
    } catch {
      /* ignore */
    }
    const e = new Error(err instanceof FTPError ? `${err.code} ${err.message}` : err.message);
    e.ftpHint = ftpHint(err);
    throw e;
  }
}

// List a remote directory (handy for checking /user before/after upload).
async function ls({ host, port, user, password, dir }) {
  const h = normHost(host);
  if (!h) throw new Error('PS4 IP/host is required.');
  const client = makeClient();
  try {
    await client.access({ host: h, port: parseInt(port || DEFAULT_PORT, 10), user: user || 'anonymous', password: password || '', secure: false });
    const entries = await client.list(dir || '/');
    const pwd = await client.pwd();
    client.close();
    return {
      pwd,
      entries: entries.map((e) => ({ name: e.name, size: e.size, type: e.type, rawModifiedAt: e.rawModifiedAt })),
    };
  } catch (err) {
    try {
      client.close();
    } catch {
      /* ignore */
    }
    const e = new Error(err instanceof FTPError ? `${err.code} ${err.message}` : err.message);
    e.ftpHint = ftpHint(err);
    throw e;
  }
}

function ftpHint(err) {
  const code = (err && err.code) || '';
  const msg = String((err && err.message) || '');
  if (code === 'ECONNREFUSED') {
    return (
      'ECONNREFUSED: nothing is listening on that port.\n' +
      '  - Is the PS4 jailbroken with GoldHEN right now? FTP dies on every reboot.\n' +
      '  - GoldHEN FTP is port 2121 by default (payload servers using ps4-ftp use 21).\n' +
      '  - In GoldHEN settings, make sure the FTP server is enabled.'
    );
  }
  if (code === 'ETIMEDOUT' || /timed? ?out/i.test(msg)) {
    return 'Timed out. Check the PS4 IP (Settings > System > System Information), that both devices are on the same network, and that no firewall blocks the port.';
  }
  if (code === 'ENOTFOUND' || code === 'EHOSTUNREACH') {
    return 'Host not found / unreachable. Double-check the console IP address.';
  }
  if (code === '530' || /login|auth/i.test(msg)) {
    return 'Login rejected. GoldHEN FTP usually accepts anonymous login; leave user/password empty or use "anonymous".';
  }
  if (code === '550' || /permission|denied/i.test(msg)) {
    return 'The console refused that path. Try the root "/" and check the folder exists with the FTP listing.';
  }
  return null;
}

module.exports = { upload, probe, ls, DEFAULT_PORT, ftpHint };
