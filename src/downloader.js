// Downloads PUP files into ./downloads with resume support, live progress,
// MD5 verification and a small jobs registry the UI can poll.

const fs = require('fs');
const path = require('path');
const https = require('https');
const http = require('http');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const mega = require('./mega');
const catalog = require('./catalog');

const DOWNLOAD_DIR = path.join(__dirname, '..', 'downloads');

const jobs = new Map(); // id -> job
const aborts = new Map(); // id -> AbortController
let jobCounter = 0;

function ensureDir() {
  fs.mkdirSync(DOWNLOAD_DIR, { recursive: true });
}

function newJob({ version, kind, source, md5 }) {
  const id = `job-${++jobCounter}`;
  const job = {
    id,
    version,
    kind: kind || 'sys',
    source,
    md5: (md5 || '').toLowerCase() || null,
    state: 'queued', // queued | downloading | verifying | done | error | cancelled
    received: 0,
    total: 0,
    speed: 0,
    percent: 0,
    file: null,
    error: null,
    startedAt: null,
    finishedAt: null,
    verified: null,
  };
  jobs.set(id, job);
  return job;
}

function getJob(id) {
  return jobs.get(id) || null;
}

function listJobs() {
  return Array.from(jobs.values()).sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
}

function targetPath(version, kind) {
  ensureDir();
  const label = kind === 'rec' ? 'REC' : 'SYS';
  return path.join(DOWNLOAD_DIR, `PS4UPDATE_${version}_${label}.PUP`);
}

function humanSize(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(n >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function trackProgress(job, received, total, extra) {
  const now = Date.now();
  job.received = received;
  job.total = total || job.total;
  job.percent = job.total ? Math.min(100, Math.round((received / job.total) * 1000) / 10) : 0;
  job.speed = (extra && extra.speed) || job.speed;
  emit(job);
}

function emit(job) {
  if (typeof job._onUpdate === 'function') job._onUpdate(job);
}

// ---------- HTTP(S) with resume ----------
function httpDownload(url, job, dest, signal) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('http:') ? http : https;
    let existing = 0;
    try {
      existing = fs.statSync(dest).size;
    } catch {
      existing = 0;
    }

    const request = lib.get(
      url,
      {
        headers: {
          'user-agent': 'Mozilla/5.0 (PSUM; +https://github.com/OnyxSoul-1/PSUM)',
          ...(existing > 0 ? { range: `bytes=${existing}-` } : {}),
        },
        timeout: 60_000,
        signal,
      },
      (res) => {
        job.state = 'downloading';
        job.startedAt = job.startedAt || Date.now();

        if (res.statusCode === 416) {
          // Range not satisfiable -> file already complete
          res.resume();
          return resolve(existing);
        }
        if (res.statusCode >= 400 && res.statusCode !== 206) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode} from ${new URL(url).hostname}`));
        }

        const resuming = res.statusCode === 206;
        const prevSize = resuming ? existing : 0;
        if (!resuming && existing) {
          // server ignored Range: restart
          existing = 0;
        }
        const length = parseInt(res.headers['content-length'] || '0', 10);
        job.total = prevSize + length;

        let received = prevSize;
        let lastTick = Date.now();
        let lastBytes = received;
        const out = fs.createWriteStream(dest, resuming ? { flags: 'a' } : { flags: 'w' });

        res.on('data', (chunk) => {
          received += chunk.length;
          const now = Date.now();
          if (now - lastTick >= 500) {
            const speed = ((received - lastBytes) * 1000) / (now - lastTick);
            lastTick = now;
            lastBytes = received;
            trackProgress(job, received, job.total, { speed });
          }
        });

        pipeline(res, out)
          .then(() => {
            trackProgress(job, received, job.total);
            resolve(received);
          })
          .catch(reject);
      }
    );
    request.on('timeout', () => request.destroy(new Error('connection timed out')));
    request.on('error', reject);
  });
}

// ---------- MEGA ----------
async function megaDownload(link, version, job, dest, signal) {
  const { storage, file, all } = await mega.resolve(link, version, (m) => {
    job.error = null;
    job.note = m;
    emit(job);
  });
  try {
    if (/\.(zip|7z|rar)$/i.test(file.name)) {
      throw new Error(
        `MEGA share only has an archive (${file.name}). PSUM will not unpack archives automatically - grab it and extract PS4UPDATE.PUP yourself.`
      );
    }
    job.state = 'downloading';
    job.startedAt = job.startedAt || Date.now();
    job.total = file.size;
    const out = fs.createWriteStream(dest, { flags: 'w' });
    let lastTick = Date.now();
    let lastBytes = 0;
    await mega.stream(file, out, (received, total) => {
      const now = Date.now();
      const extra = {};
      if (now - lastTick >= 500) {
        extra.speed = ((received - lastBytes) * 1000) / (now - lastTick);
        lastTick = now;
        lastBytes = received;
      }
      trackProgress(job, received, total, extra);
    }, signal);
  } finally {
    try {
      storage.close();
    } catch {
      /* ignore */
    }
  }
}

// ---------- MD5 ----------
function md5File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5');
    fs.createReadStream(file)
      .on('data', (c) => hash.update(c))
      .once('error', reject)
      .once('end', () => resolve(hash.digest('hex')));
  });
}

// ---------- Public API ----------

/**
 * Start downloading a firmware.
 * source: { type: 'mega'|'http', link: string } or omitted to fail with a helpful message.
 */
function start({ version, kind = 'sys', source, md5 }) {
  ensureDir();
  const fw = catalog.find(version);
  if (!fw) {
    return { error: `Unknown firmware version "${version}". Check the list with GET /api/firmwares.` };
  }
  if (!source || !source.link) {
    return {
      error:
        'No download source. Sony only publishes the newest PUP, so older firmwares need a MEGA/HTTP link. ' +
        'Use the source links listed in GET /api/firmwares/:version, or pass { "source": { "type": "mega", "link": "https://mega.nz/..." } }.',
    };
  }
  const type = source.type || (/mega\.nz|mega\.co\.nz/.test(source.link) ? 'mega' : 'http');
  const dest = targetPath(fw.version, kind);
  const job = newJob({ version: fw.version, kind, source: type, md5 });
  job.dest = dest;
  const controller = new AbortController();
  aborts.set(job.id, controller);

  (async () => {
    try {
      if (type === 'mega') await megaDownload(source.link, fw.version, job, dest, controller.signal);
      else await httpDownload(source.link, job, dest, controller.signal);

      job.total = job.total || fs.statSync(dest).size;
      job.state = 'verifying';
      emit(job);

      const actual = await md5File(dest);
      job.file = dest;
      if (job.md5) {
        job.verified = actual === job.md5;
        job.actualMd5 = actual;
        if (!job.verified) {
          job.state = 'error';
          job.error = `MD5 mismatch! expected ${job.md5}, got ${actual}. File kept at ${dest} - do NOT flash it.`;
          job.finishedAt = Date.now();
          emit(job);
          return;
        }
      } else {
        job.actualMd5 = actual;
        job.verified = null; // nothing to compare against
      }
      job.state = 'done';
      job.finishedAt = Date.now();
      emit(job);
    } catch (err) {
      if (controller.signal.aborted) {
        job.state = 'cancelled';
        job.finishedAt = Date.now();
        emit(job);
      } else {
        job.state = 'error';
        job.error = err.message;
        job.finishedAt = Date.now();
        emit(job);
      }
    } finally {
      aborts.delete(job.id);
    }
  })();

  return { job };
}

function cancel(id) {
  const job = jobs.get(id);
  if (!job) return false;
  if (job.state === 'downloading' || job.state === 'queued' || job.state === 'verifying') {
    const ctrl = aborts.get(id);
    if (ctrl) ctrl.abort();
    job.state = 'cancelled';
    job.finishedAt = Date.now();
    emit(job);
    return true;
  }
  return false;
}

function listFiles() {
  ensureDir();
  return fs
    .readdirSync(DOWNLOAD_DIR)
    .filter((n) => /\.pup$/i.test(n))
    .map((name) => {
      const p = path.join(DOWNLOAD_DIR, name);
      const st = fs.statSync(p);
      return { name, path: p, size: st.size, sizeHuman: humanSize(st.size), mtime: st.mtimeMs };
    });
}

module.exports = {
  start,
  cancel,
  getJob,
  listJobs,
  listFiles,
  md5File,
  humanSize,
  DOWNLOAD_DIR,
};
