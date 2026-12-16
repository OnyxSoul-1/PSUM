/* PSUM front-end. Plain JS, no build step. */
'use strict';

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

const state = {
  firmwares: [],
  latest: null,
  meta: null,
  jobs: new Map(),
  pollTimer: null,
  files: [],
};

/* ─────────────── static (GitHub Pages / file://) fallback ───────────────
   When there is no PSUM server, the dashboard still has to be readable: the
   firmware list, the jailbreak verdicts and the "check my console" box all work
   from a pre-generated snapshot (public/fwdata.js). Actions that need a server
   (downloads, LAN scan, FTP, import) say so instead of failing silently. */
let STATIC_MODE = false;

/** Live API call. Throws on network failure or non-2xx. */
async function apiRaw(path, opts) {
  const res = await fetch(path, {
    headers: { 'content-type': 'application/json' },
    ...opts,
    body: opts && opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(data.error || `HTTP ${res.status}`);
    err.data = data;
    err.status = res.status;
    throw err;
  }
  return data;
}

function staticSnapshot() {
  return (typeof window !== 'undefined' && window.PSUM_STATIC) || null;
}

function staticFirmwares(query, onlyJb) {
  const snap = staticSnapshot();
  if (!snap) return [];
  const norm = (v) => {
    const m = String(v || '').trim().match(/^(\d+)(?:\.(\d+))?$/);
    if (!m) return String(v || '').trim();
    const major = String(parseInt(m[1], 10));
    return m[2] === undefined ? `${major}.00` : `${major}.${m[2].padStart(2, '0')}`;
  };
  let list = snap.firmwares.map((f) => ({
    ...f,
    status: 'archived',
    jailbreakInfo: f.jailbreak
      ? { ok: true, chain: f.chain, goldhen: f.goldhen, max: snap.kb.jailbreakMax, note: f.note || '' }
      : { ok: false, max: snap.kb.jailbreakMax, reason: `No public exploit. Stay on ${snap.kb.jailbreakMax} or lower.` },
  }));
  const q = String(query || '').trim().toLowerCase();
  if (q) {
    const nq = norm(q);
    list = list.filter((f) => f.version.includes(q) || f.version.includes(nq) || (f.chain || '').toLowerCase().includes(q));
  }
  if (onlyJb) list = list.filter((f) => f.jailbreak);
  return list;
}

function staticMeta() {
  const snap = staticSnapshot();
  return {
    updated: snap && snap.updated,
    sources: (snap && snap.sources) || {},
    psn: {},
    latestFromPsn: null,
    jailbreakMax: (snap && snap.kb && snap.kb.jailbreakMax) || '14.02',
    lanUrls: [],
    downloadDir: './downloads',
    hostUrl: 'host/',
    staticMode: true,
  };
}

/** API call that degrades to the bundled snapshot when there is no server. */
async function api(path, opts) {
  if (STATIC_MODE) return staticAnswer(path, opts);
  try {
    return await apiRaw(path, opts);
  } catch (e) {
    const offline = !e.status || e.status === 404 || e.status === 405;
    if (!offline || !staticSnapshot()) throw e;
    enterStaticMode();
    return staticAnswer(path, opts);
  }
}

function enterStaticMode() {
  if (STATIC_MODE) return;
  STATIC_MODE = true;
  const el = document.createElement('div');
  el.className = 'staticbar';
  el.innerHTML =
    '👀 <b>Static preview</b> — this page is being served as plain files (GitHub Pages), so there is no PSUM server behind it. ' +
    'The firmware list and jailbreak answers are real; downloads, LAN scan, FTP and file import need ' +
    '<code>npm start</code> on your own machine. ' +
    '<a href="https://github.com/OnyxSoul-1/PSUM#quick-start">How to run it →</a>';
  document.body.insertBefore(el, document.body.firstChild);
}

function staticAnswer(path, opts) {
  const [pathname, qs] = String(path).split('?');
  const params = new URLSearchParams(qs || '');
  if (pathname === '/api/meta') return staticMeta();
  if (pathname === '/api/firmwares') {
    return { latestFromPsn: null, count: 0, firmwares: staticFirmwares(params.get('q'), params.get('jailbreak') === '1') };
  }
  const m = pathname.match(/^\/api\/firmwares\/([^/]+)$/);
  if (m) {
    const fw = staticFirmwares('').find((f) => f.version === decodeURIComponent(m[1]) || f.version === String(decodeURIComponent(m[1])).padStart(4, '0'));
    if (!fw) throw new Error(`No firmware "${decodeURIComponent(m[1])}"`);
    return fw;
  }
  const w = pathname.match(/^\/api\/firmwares\/([^/]+)\/where$/);
  if (w) {
    const v = decodeURIComponent(w[1]);
    const snap = staticSnapshot();
    return {
      version: v,
      md5: null,
      recMd5: null,
      sources: [
        { kind: 'archive', label: 'Darthsternie firmware archive', note: 'Full archive with MEGA mirrors.', page: (snap && snap.sources.archive) || 'https://darthsternie.net/ps4-firmwares/' },
        { kind: 'archive', label: 'DKS firmware list', note: 'Retail / recovery / testkit lists with MD5 hashes.', page: 'https://darksoftware.xyz/PS4/FWlist' },
      ],
    };
  }
  if (pathname === '/api/downloads' || pathname === '/api/downloads/jobs') {
    return pathname.endsWith('/jobs') ? { jobs: [] } : { files: [], jobs: [] };
  }
  throw new Error('This action needs the PSUM server (run npm start). The static preview cannot do it.');
}

function toast(msg, kind) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast show ${kind || ''}`;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (el.className = 'toast'), 4200);
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function humanSize(bytes) {
  if (!bytes) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let n = Number(bytes);
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(n >= 10 || i === 0 ? 0 : 1)} ${u[i]}`;
}

function humanSpeed(bps) {
  if (!bps) return '—';
  return `${humanSize(bps)}/s`;
}

function timeAgo(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  return `${Math.round(s / 3600)}h ago`;
}

/* ─────────────── tabs ─────────────── */
$$('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    $$('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    $$('.tabpane').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab.dataset.tab}`));
  });
});

function goTab(name) {
  const t = $(`.tab[data-tab="${name}"]`);
  if (t) t.click();
}

/* ─────────────── boot ─────────────── */
async function boot() {
  try {
    const meta = await api('/api/meta');
    state.meta = meta;
    state.latest = meta.latestFromPsn;

    $('#psnPill').innerHTML = `psn: <b>${esc(state.latest || 'n/a')}</b>`;
    $('#jbPill').innerHTML = `jailbreak ≤ <b>${esc(meta.jailbreakMax)}</b>`;

    const lan = (meta.lanUrls || [])[0];
    const base = location.pathname.replace(/[^/]*$/, '');
    const hostUrl = lan ? `${lan.url}/host/` : `${location.origin}${base}host/`;
    state.hostUrl = hostUrl;
    $('#lanPill').innerHTML = `host: <b>${esc(lan ? lan.ip : location.hostname)}</b>`;
    $('#hostUrl').textContent = hostUrl;
    $('#openHost').href = 'host/';
    if (meta.staticMode) {
      $('#psnPill').innerHTML = 'psn: <b>run locally</b>';
      $('#lanPill').innerHTML = 'host: <b>needs npm start</b>';
    }

    $('#adviceLine').innerHTML = state.latest
      ? `Sony currently serves <b>${esc(state.latest)}</b>. Public jailbreaks stop at <b>${esc(meta.jailbreakMax)}</b>. ` +
        `${compare(state.latest, meta.jailbreakMax) > 0 ? 'If you are on the latest, you updated past the fun. Sorry.' : 'Right now the newest PUP is still jailbreakable — but that changes without warning.'}`
      : `Public jailbreaks stop at <b>${esc(meta.jailbreakMax)}</b>. Anything newer is a one-way door.`;

    await loadFirmwares();
    await refreshFiles();
    await refreshJobs();
    startPolling();
  } catch (e) {
    toast(`Server error: ${e.message}`, 'bad');
  }
}

function compare(a, b) {
  const pa = String(a).split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/* ─────────────── firmware table ─────────────── */
async function loadFirmwares() {
  const q = $('#search').value.trim();
  const jb = $('#onlyJb').checked ? '1' : '';
  const data = await api(`/api/firmwares?q=${encodeURIComponent(q)}&jailbreak=${jb}`);
  state.firmwares = data.firmwares;
  state.latest = data.latestFromPsn || state.latest;

  const dl = $('#verList');
  dl.innerHTML = state.firmwares.map((f) => `<option value="${esc(f.version)}">`).join('');

  const tbody = $('#fwTable tbody');
  tbody.innerHTML = state.firmwares
    .map((f) => {
      const statusBadge =
        f.status === 'current'
          ? '<span class="badge info">newest on PSN</span>'
          : f.status === 'behind'
          ? '<span class="badge dim">archived</span>'
          : f.status === 'ahead'
          ? '<span class="badge warn">not on PSN yet</span>'
          : '<span class="badge dim">archived</span>';
      const jbBadge = f.jailbreak
        ? `<span class="badge ok">yes</span>`
        : `<span class="badge no">no public exploit</span>`;
      const md5 = f.sysMd5 ? `<code>${esc(f.sysMd5)}</code>` : '<span class="muted">—</span>';
      return `<tr>
        <td class="ver">${esc(f.version)}</td>
        <td>${statusBadge}</td>
        <td>${jbBadge}</td>
        <td${f.guide ? ` title="${esc(f.guide)}"` : ''}>${f.chain ? esc(f.chain) : '<span class="muted">—</span>'}</td>
        <td class="md5">${md5}</td>
        <td><button class="btn small" data-pick="${esc(f.version)}">use</button></td>
      </tr>`;
    })
    .join('');

  $$('[data-pick]', tbody).forEach((b) =>
    b.addEventListener('click', () => {
      $('#dlVer').value = b.dataset.pick;
      $('#dlMd5').value = '';
      goTab('get');
      toast(`Selected ${b.dataset.pick} — paste a source link next.`);
    })
  );

  $('#fwFoot').textContent = `${state.firmwares.length} version(s) · newest PSN: ${state.latest || 'unknown'} · jailbreak max ${state.meta.jailbreakMax} · archive data from darthsternie.net, jailbreak support from WebKitty`;
}

$('#search').addEventListener('input', () => loadFirmwares());
$('#onlyJb').addEventListener('change', () => loadFirmwares());

/* ─────────────── check my console ─────────────── */
$('#checkCur').addEventListener('click', checkCurrent);
$('#curVer').addEventListener('keydown', (e) => e.key === 'Enter' && checkCurrent());

async function checkCurrent() {
  const raw = $('#curVer').value.trim();
  const out = $('#curResult');
  out.className = 'result';
  out.classList.remove('hidden');
  if (!raw) return toast('Type your firmware version first, e.g. 11.00', 'bad');
  try {
    const fw = await api(`/api/firmwares/${encodeURIComponent(raw)}`);
    const info = fw.jailbreakInfo;
    const lines = [];
    lines.push(`<b>Firmware ${esc(fw.version)}</b> — ${info.ok ? '<span class="badge ok">jailbreakable</span>' : '<span class="badge no">not jailbreakable yet</span>'}`);
    if (info.ok) {
      if (info.chain) lines.push(`Chain: ${esc(info.chain)}`);
      if (info.goldhen) lines.push(`GoldHEN: ${esc(info.goldhen)}`);
      lines.push(`Highest jailbreakable right now: ${esc(info.max)} — do not update past it.`);
      if (state.latest && fw.version === state.latest) lines.push(`You are on the newest PSN firmware. If you want to stay here, enable GoldHEN's built-in Update Blocker and keep Automatic Downloads off.`);
      else if (state.latest) lines.push(`You are behind the newest PSN firmware (${esc(state.latest)}). Staying put is safer than updating.`);
      else lines.push(`${esc(info.max)} is the ceiling. Staying put is safer than updating.`);
    } else {
      lines.push(esc(info.reason));
      lines.push(`Highest jailbreakable: ${esc(info.max)}. A PS4 cannot be downgraded, so this console needs a newer exploit before it can run homebrew.`);
    }
    if (fw.guide) lines.push('', `<span class="muted">${esc(fw.guide)}</span>`);
    out.innerHTML = lines.join('<br>');
    out.classList.add(info.ok ? 'good' : 'bad');
  } catch (e) {
    out.textContent = e.message;
    out.classList.add('bad');
  }
}

/* ─────────────── local PUP import ─────────────── */
function impVer() {
  return $('#impVer').value.trim();
}
function impKind() {
  return $('#impKind').value;
}

/* ── pick files: works with or without a server ──
   1. hash locally (Web Worker, streaming) and compare with the catalogue; no upload
   2. if a PSUM server is there, upload the file so it lands in ./downloads
   3. in static mode, offer an install-named copy only for a supported SYS match */
function verifyInBrowser(file, onProgress) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker('verify-worker.js');
    } catch (e) {
      return reject(new Error('this browser blocks web workers'));
    }
    worker.onmessage = (e) => {
      const m = e.data || {};
      if (m.type === 'progress') onProgress(m.bytes);
      else if (m.type === 'done') {
        worker.terminate();
        resolve({ md5: m.md5, bytes: m.bytes });
      } else if (m.type === 'error') {
        worker.terminate();
        reject(new Error(m.message));
      }
    };
    worker.onerror = (err) => {
      worker.terminate();
      reject(new Error((err && err.message) || 'worker failed'));
    };
    worker.postMessage({ type: 'verify', file });
  });
}

function catalogueMatch(md5) {
  const snap = staticSnapshot();
  if (!snap) return null;
  const h = String(md5 || '').toLowerCase();
  for (const f of snap.firmwares) {
    if (f.sysMd5 && f.sysMd5.toLowerCase() === h) return { version: f.version, kind: 'sys', fw: f };
    if (f.recMd5 && f.recMd5.toLowerCase() === h) return { version: f.version, kind: 'rec', fw: f };
  }
  return null;
}

async function uploadFile(file) {
  const out = $('#impOut');
  const bar = $('#impBar');
  if (!file) return;
  out.classList.remove('hidden');
  out.className = 'result';
  bar.className = 'bar';
  bar.style.width = '0%';

  const wantsVersion = impVer();
  out.innerHTML = `Reading <b>${esc(file.name)}</b> (${humanSize(file.size)}) in your browser…<br><span class="muted tiny">The file is not uploaded for this step — the hash is computed locally.</span>`;

  let local = null;
  try {
    local = await verifyInBrowser(file, (bytes) => {
      const pct = file.size ? (bytes / file.size) * 100 : 0;
      bar.style.width = `${pct}%`;
      out.innerHTML = `Hashing <b>${esc(file.name)}</b> — ${humanSize(bytes)} / ${humanSize(file.size)} (${pct.toFixed(0)}%)…`;
    });
  } catch (e) {
    // no worker support (old browser, file://): fall through and let the server hash it
    local = null;
    out.innerHTML = `Could not hash the file locally (${esc(e.message)}). Trying the server path…`;
  }

  if (local) {
    const match = catalogueMatch(local.md5);
    const claimed = wantsVersion ? staticFirmwares('').find((f) => f.version === String(wantsVersion)) : null;
    const expected = match ? (match.kind === 'rec' ? match.fw.recMd5 : match.fw.sysMd5) : claimed ? (impKind() === 'rec' ? claimed.recMd5 : claimed.sysMd5) : null;
    const matches = expected ? expected.toLowerCase() === local.md5 : null;
    const supportedSys = Boolean(match && match.kind === 'sys' && match.fw.jailbreak === true);
    const recoveryPup = Boolean(match && match.kind === 'rec');
    const unsupportedSys = Boolean(match && match.kind === 'sys' && match.fw.jailbreak !== true);
    const resultClass = supportedSys ? 'good' : match ? 'warn' : matches === false ? 'bad' : '';

    const lines = [];
    lines.push(`<b>${esc(file.name)}</b> · ${humanSize(local.bytes)}`);
    lines.push(`md5 <code>${esc(local.md5)}</code>`);
    if (match) {
      lines.push(`✅ <b>MD5 matches the catalogue-listed ${esc(match.version)} ${match.kind.toUpperCase()} PUP.</b> This is a match to the archived hash reference, not a Sony signature check.`);
      if (recoveryPup) lines.push('⚠ This is REC, not the normal update. Do not use it for this job; recovery with Initialize can wipe data.');
      else if (unsupportedSys) lines.push(`⚠ The catalogue lists no public jailbreak for ${esc(match.version)}. Do not install it if you want homebrew.`);
    } else if (matches === false) {
      lines.push(`❌ <b>Not ${esc(claimed ? claimed.version : wantsVersion)} ${impKind().toUpperCase()}.</b> That version's md5 is <code>${esc(expected)}</code>. This file may be a different version, a partial/corrupt download, or not a PS4 PUP.`);
      const guess = catalogueMatch(local.md5);
      if (guess) lines.push(`It <i>does</i> match ${esc(guess.version)} ${guess.kind.toUpperCase()}.`);
    } else {
      lines.push('⚠ No catalogue hash to compare against, so treat it as unverified. Cross-check it on the archive page before flashing.');
    }
    out.className = `result ${resultClass}`;
    bar.className = `bar ${resultClass}`;
    bar.style.width = '100%';
    out.innerHTML = lines.join('<br>');

    if (!match && matches === false) {
      toast('That file is not the PUP you asked for — see the md5', 'bad');
      return;
    }

    if (STATIC_MODE) {
      const dl = document.createElement('div');
      dl.style.marginTop = '10px';
      if (supportedSys) {
        const a = document.createElement('a');
        a.className = 'btn small';
        a.href = URL.createObjectURL(file);
        a.download = 'PS4UPDATE.PUP';
        a.textContent = 'save supported SYS as PS4UPDATE.PUP';
        dl.appendChild(a);
        const stick = document.createElement('a');
        stick.className = 'btn ghost small';
        stick.style.marginTop = '10px';
        stick.style.display = 'inline-block';
        stick.href = 'check.html';
        stick.textContent = 'I put it on the USB stick — check it there';
        dl.appendChild(stick);
        const hint = document.createElement('div');
        hint.className = 'muted tiny';
        hint.style.marginTop = '8px';
        hint.innerHTML = 'This page has no server, so nothing was uploaded. Copy the supported SYS file to <code>PS4/UPDATE/PS4UPDATE.PUP</code>, then check it from the stick.';
        dl.appendChild(hint);
      } else {
        const hint = document.createElement('div');
        hint.className = 'muted tiny';
        hint.style.marginTop = '8px';
        hint.textContent = recoveryPup
          ? 'No install-name copy is offered for a REC recovery image. Get the matching SYS PUP for a normal update.'
          : unsupportedSys
          ? 'No install-name copy is offered because this SYS version has no public jailbreak.'
          : 'No install-name copy is offered because the hash is unverified. Confirm it against a trusted reference first.';
        dl.appendChild(hint);
      }
      out.appendChild(dl);
      toast(supportedSys ? 'Supported SYS MD5 match in your browser' : recoveryPup ? 'REC match — not a normal update' : unsupportedSys ? 'SYS match, but no public jailbreak' : matches === false ? 'This is not the requested PUP' : 'No catalogue MD5 is available to verify this file', supportedSys ? 'good' : matches === false ? 'bad' : '');
      return;
    }

    // keep the verdict visible while the upload runs in the same panel
    const verdict = out.innerHTML;
    await serverImport(file, out, bar, verdict);
    // the file is in ./downloads now; the next stop is the stick, and the stick test proves the copy
    // (skip when the upload itself failed — the panel is showing the error, not a success)
    if (out.className.includes('good')) {
      const stick = document.createElement('a');
      stick.className = 'btn ghost small';
      stick.style.marginTop = '10px';
      stick.style.display = 'inline-block';
      stick.href = 'check.html';
      stick.textContent = 'copy it to the USB stick, then check it there →';
      out.appendChild(stick);
    }
    return;
  }

  await serverImport(file, out, bar);
}

// test hook: the jsdom suite needs to drive this directly
if (typeof window !== 'undefined') window.__testUpload = (f) => uploadFile(f);

async function serverImport(file, out, bar, keepHtml) {
  const qs = new URLSearchParams({ kind: impKind() });
  if (impVer()) qs.set('version', impVer());
  bar.className = 'bar';
  bar.style.width = '0%';
  const prefix = keepHtml ? `${keepHtml}<br><span class="muted tiny">Now uploading it to PSUM so it lands in ./downloads…</span>` : '';
  out.innerHTML = `${prefix}<br><span class="muted tiny">Uploading ${esc(file.name)} (${humanSize(file.size)})…</span>`;

  const xhr = new XMLHttpRequest();
  xhr.open('POST', `/api/import?${qs.toString()}`);
  xhr.setRequestHeader('x-filename', file.name);
  xhr.upload.onprogress = (e) => {
    if (!e.lengthComputable) return;
    const pct = (e.loaded / e.total) * 100;
    bar.style.width = `${pct}%`;
    out.innerHTML = `${prefix}<br><span class="muted tiny">Uploading ${esc(file.name)} — ${humanSize(e.loaded)} / ${humanSize(e.total)} (${pct.toFixed(0)}%)</span>`;
  };
  xhr.onload = () => {
    let data = {};
    try {
      data = JSON.parse(xhr.responseText || '{}');
    } catch {}
    bar.style.width = '100%';
    if (xhr.status >= 200 && xhr.status < 300) {
      showImportResult(data, prefix);
      refreshFiles();
      refreshJobs();
    } else {
      bar.className = 'bar bad';
      out.className = 'result bad';
      if (xhr.status === 404 || xhr.status === 405) {
        out.innerHTML = 'This page is running without the PSUM server, so it cannot store files. The local hash check above still works — or run <code>npm start</code>.';
        enterStaticMode();
      } else {
        out.textContent = data.error || `Upload failed (HTTP ${xhr.status})`;
      }
    }
  };
  xhr.onerror = () => {
    bar.className = 'bar bad';
    out.className = 'result bad';
    out.textContent = 'Upload failed — connection dropped. Large files on flaky Wi-Fi do that; try a cable, or use the USB-stick path.';
  };
  xhr.send(file);
}

function showImportResult(d, keepHtml) {
  const out = $('#impOut');
  const bar = $('#impBar');
  const fw = d.version ? staticFirmwares('').find((f) => f.version === String(d.version)) : null;
  const matched = d.verified === true;
  const mismatch = d.verified === false;
  const recovery = matched && d.kind === 'rec';
  const unsupportedSys = matched && d.kind === 'sys' && (!fw || fw.jailbreak !== true);
  const good = matched && d.kind === 'sys' && fw && fw.jailbreak === true;
  const resultClass = good ? 'good' : recovery || unsupportedSys ? 'warn' : mismatch ? 'bad' : '';
  out.classList.remove('hidden');
  out.className = `result ${resultClass}`;
  bar.className = `bar ${resultClass}`;
  bar.style.width = '100%';

  const lines = [];
  if (d.version) {
    lines.push(`<b>Detected: ${esc(d.version)} ${esc((d.kind || 'sys').toUpperCase())}</b> ${d.inferredFromHash ? '<span class="badge ok">matched by hash</span>' : d.verified === true ? '<span class="badge ok">MD5 match</span>' : d.verified === false ? '<span class="badge no">MD5 mismatch</span>' : '<span class="badge warn">unverified</span>'}`);
  } else {
    lines.push('<b>Version not recognised</b> <span class="badge warn">unverified</span>');
  }
  lines.push(`saved as <code>${esc(d.name)}</code> · ${esc(d.sizeHuman)} · md5 <code>${esc(d.md5)}</code>`);
  if (d.expectedMd5 && mismatch) lines.push(`catalogue md5 for that version: <code>${esc(d.expectedMd5)}</code>`);
  if (recovery) lines.push('⚠ This is REC, not a normal update. Recovery with Initialize can wipe data; do not use it for this job.');
  if (unsupportedSys) lines.push('⚠ This SYS version has no public jailbreak in the catalogue. Do not install it if you want public homebrew.');
  if (d.warnings && d.warnings.length) {
    lines.push('');
    d.warnings.forEach((w) => lines.push(`⚠ ${esc(w)}`));
  }
  lines.push('');
  lines.push(good ? '✅ The file matches the catalogue-listed SYS MD5. Use the normal USB update path; never use REC or Safe Mode Initialize.' : recovery ? '⚠ Do not install this REC file for a normal update.' : unsupportedSys ? '⚠ Do not install this firmware if you want a public jailbreak.' : mismatch ? '❌ Do not install: the file does not match the expected MD5.' : '⚠ No catalogue MD5 is available. Do not install until you independently confirm the file.');
  const html = lines.join('<br>');
  out.innerHTML = keepHtml ? `${keepHtml}<hr style="border:none;border-top:1px solid #223052;margin:12px 0">${html}` : html;
  toast(good ? 'Supported SYS PUP matches the catalogue MD5' : recovery ? 'REC match — not a normal update' : unsupportedSys ? 'SYS match, but no public jailbreak' : mismatch ? 'PUP imported, but MD5 mismatch' : 'PUP imported, but no catalogue MD5 is available', good ? 'good' : mismatch ? 'bad' : '');
}

async function importPath() {
  if (STATIC_MODE) {
    toast('Reading a path only works on the machine running PSUM. Use “choose file” here — it verifies in your browser.', 'bad');
    return;
  }
  const p = $('#impPath').value.trim();
  const out = $('#impOut');
  out.classList.remove('hidden');
  out.className = 'result';
  if (!p) return toast('Type a path first, e.g. /home/me/PS4UPDATE.PUP', 'bad');
  out.textContent = 'Hashing that file…';
  try {
    const d = await api('/api/import/path', { method: 'POST', body: { path: p, version: impVer() || undefined, kind: impKind() } });
    $('#impBar').className = 'bar good';
    $('#impBar').style.width = '100%';
    showImportResult(d);
    refreshFiles();
    refreshJobs();
  } catch (e) {
    out.className = 'result bad';
    out.textContent = e.message;
  }
}

function wireImport() {
  const dz = $('#dropzone');
  const pick = $('#filePick');
  $('#pickBtn').addEventListener('click', () => pick.click());
  dz.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    pick.click();
  });
  pick.addEventListener('change', () => {
    if (pick.files && pick.files[0]) uploadFile(pick.files[0]);
    pick.value = '';
  });
  ['dragenter', 'dragover'].forEach((ev) =>
    dz.addEventListener(ev, (e) => {
      e.preventDefault();
      dz.classList.add('over');
    })
  );
  ['dragleave', 'drop'].forEach((ev) =>
    dz.addEventListener(ev, (e) => {
      e.preventDefault();
      dz.classList.remove('over');
    })
  );
  dz.addEventListener('drop', (e) => {
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) uploadFile(f);
  });
  $('#impPathBtn').addEventListener('click', importPath);
  $('#impPath').addEventListener('keydown', (e) => e.key === 'Enter' && importPath());
  // name the tab after what people actually want
  const firstTab = document.querySelector('.tab[data-tab="get"]');
  if (firstTab) firstTab.textContent = '2 · Add / download PUP';
}

/* ─────────────── downloads ─────────────── */
$('#dlStart').addEventListener('click', startDownload);
$('#dlRefresh').addEventListener('click', () => {
  refreshJobs();
  refreshFiles();
});

$('#dlWhere').addEventListener('click', async () => {
  if (needsServer('Looking up sources')) return;
  const version = $('#dlVer').value.trim();
  const out = $('#dlWhereOut');
  out.classList.remove('hidden');
  if (!version) {
    out.className = 'result bad';
    out.textContent = 'Pick a firmware version first.';
    return;
  }
  try {
    const data = await api(`/api/firmwares/${encodeURIComponent(version)}/where`);
    const rows = data.sources
      .map(
        (s) =>
          `<b>${esc(s.label)}</b><br><a href="${esc(s.page)}" target="_blank" rel="noopener">${esc(s.page)}</a><br><span class="muted">${esc(s.note)}</span>`
      )
      .join('<hr style="border:none;border-top:1px solid #223052;margin:12px 0">');
    const md5 = data.md5 ? `<br>MD5 for ${esc(data.version)} SYS: <code>${esc(data.md5)}</code>` : '';
    out.className = 'result';
    out.innerHTML = rows + md5 + `<br><br><span class="muted tiny">MEGA “file” links are the ones PSUM can download directly. Folder links work too — PSUM picks the matching PUP inside.</span>`;
  } catch (e) {
    out.className = 'result bad';
    out.textContent = e.message;
  }
});

function needsServer(what) {
  if (!STATIC_MODE) return false;
  toast(`${what} needs the PSUM server — run \`npm start\` on your PC, then open http://localhost:3000`, 'bad');
  return true;
}

async function startDownload() {
  if (needsServer('Downloading')) return;
  const version = $('#dlVer').value.trim();
  const kind = $('#dlKind').value;
  const md5 = $('#dlMd5').value.trim();
  const link = $('#dlSource').value.trim();
  if (!version) return toast('Pick a firmware version', 'bad');
  if (!link) {
    toast('Paste a source link, or use “Where do I get the link?”', 'bad');
    return;
  }
  const body = { version, kind, md5: md5 || undefined, source: { type: /mega\.nz|mega\.co\.nz/.test(link) ? 'mega' : 'http', link } };
  try {
    const data = await api('/api/downloads', { method: 'POST', body });
    toast(`Started: ${version} ${kind.toUpperCase()}`, 'good');
    state.jobs.set(data.job.id, data.job);
    renderJobs();
    startPolling();
  } catch (e) {
    toast(e.message, 'bad');
  }
}

function startPolling() {
  if (state.pollTimer) return;
  state.pollTimer = setInterval(async () => {
    const active = Array.from(state.jobs.values()).some((j) => ['queued', 'downloading', 'verifying'].includes(j.state));
    if (!active && !$('#tab-get').classList.contains('active')) return;
    await refreshJobs();
  }, 1200);
}

async function refreshJobs() {
  try {
    const data = await api('/api/downloads/jobs');
    data.jobs.forEach((j) => state.jobs.set(j.id, j));
    renderJobs();
  } catch {
    /* server restarting */
  }
}

function jobCard(j) {
  const pct = j.state === 'done' ? 100 : j.percent || 0;
  const barClass = j.state === 'error' ? 'bad' : j.state === 'done' ? 'good' : '';
  const stateBadge =
    j.state === 'done'
      ? j.verified === true
        ? '<span class="badge ok">verified</span>'
        : j.verified === null
        ? '<span class="badge warn">no md5 to check</span>'
        : '<span class="badge ok">done</span>'
      : j.state === 'error'
      ? '<span class="badge no">error</span>'
      : j.state === 'verifying'
      ? '<span class="badge info">checking md5</span>'
      : j.state === 'cancelled'
      ? '<span class="badge dim">cancelled</span>'
      : `<span class="badge info">${esc(j.state)}</span>`;

  const meta = [
    `${j.kind === 'rec' ? 'REC' : 'SYS'}`,
    j.total ? `${humanSize(j.received)} / ${humanSize(j.total)}` : '',
    j.speed && j.state === 'downloading' ? humanSpeed(j.speed) : '',
    j.source ? `via ${j.source}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  return `<div class="job">
    <div class="job-head">
      <div class="job-title">${esc(j.version)} ${stateBadge}</div>
      <div class="job-meta">${esc(meta)}</div>
    </div>
    <div class="progress"><div class="bar ${barClass}" style="width:${pct}%"></div></div>
    ${j.error ? `<div class="muted tiny" style="color:#ff8fa3;margin-top:8px">${esc(j.error)}</div>` : ''}
    ${j.note ? `<div class="muted tiny" style="margin-top:6px">${esc(j.note)}</div>` : ''}
    ${j.state === 'done' && j.file ? `<div class="muted tiny" style="margin-top:6px">saved: <code>${esc(j.file)}</code>${j.actualMd5 ? ` · md5 <code>${esc(j.actualMd5)}</code>` : ''}</div>` : ''}
  </div>`;
}

function renderJobs() {
  const jobs = Array.from(state.jobs.values()).sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
  const wrap = $('#jobs');
  if (!jobs.length) {
    wrap.innerHTML = '<p class="muted tiny">No downloads yet.</p>';
  } else {
    wrap.innerHTML = jobs.map(jobCard).join('');
  }
  const activeCount = jobs.filter((j) => ['queued', 'downloading', 'verifying'].includes(j.state)).length;
  $('#jobsHint').textContent = activeCount ? `${activeCount} active` : 'idle';
  if (!activeCount && state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
  renderFileSelect();
}

async function refreshFiles() {
  try {
    const data = await api('/api/downloads');
    data.files.forEach((f) => {
      if (!Array.from(state.jobs.values()).some((j) => j.file === f.path)) {
        state.jobs.set(f.name, { id: f.name, version: f.name.replace(/^PS4UPDATE_/, '').replace(/_(SYS|REC)\.PUP$/i, ''), kind: /_REC/.test(f.name) ? 'rec' : 'sys', state: 'done', verified: null, file: f.path, total: f.size, received: f.size, percent: 100 });
      }
    });
    state.files = data.files;
    const wrap = $('#files');
    wrap.innerHTML = data.files.length
      ? `<div class="files">${data.files
          .map(
            (f) => `<div class="file">
              <div><code>${esc(f.name)}</code> <span class="muted tiny">${humanSize(f.size)}</span></div>
              <div class="row tight">
                <a class="btn small" href="/downloads/${encodeURIComponent(f.name)}" download>download</a>
                <button class="btn small" data-send="${esc(f.name)}">send to PS4</button>
              </div>
            </div>`
          )
          .join('')}</div>`
      : '<p class="muted tiny">Nothing downloaded yet.</p>';

    $$('[data-send]', wrap).forEach((b) =>
      b.addEventListener('click', () => {
        $('#upFile').value = b.dataset.send;
        goTab('deliver');
        toast(`Ready to send ${b.dataset.send}`);
      })
    );
    renderHostFiles(data.files);
    renderFileSelect();
  } catch {
    /* view-only issue */
  }
}

function renderFileSelect() {
  const sel = $('#upFile');
  const files = state.files.map((f) => f.name);
  const current = sel.value;
  sel.innerHTML = files.length
    ? files.map((n) => `<option>${esc(n)}</option>`).join('')
    : `<option value="">${STATIC_MODE ? '(needs the local server)' : '(no files yet)'}</option>`;
  if (files.includes(current)) sel.value = current;
}

function renderHostFiles(files) {
  const el = $('#hostFiles');
  if (!files.length) {
    el.innerHTML = '<p class="muted tiny">No files in ./downloads yet — download one on the “Download PUP” tab first.</p>';
    return;
  }
  const base = (state.meta.lanUrls && state.meta.lanUrls[0] ? state.meta.lanUrls[0].url : location.origin);
  el.innerHTML = `<div class="files">${files
    .map(
      (f) => `<div class="file">
        <div><code>${esc(f.name)}</code> <span class="muted tiny">${humanSize(f.size)}</span></div>
        <a class="btn small" href="/downloads/${encodeURIComponent(f.name)}" target="_blank" rel="noopener">${esc(base)}/downloads/${esc(f.name)}</a>
      </div>`
    )
    .join('')}</div>`;
}

/* ─────────────── FTP delivery ─────────────── */
function ftpBody() {
  return {
    host: $('#ftpHost').value.trim(),
    port: $('#ftpPort').value.trim() || 2121,
    user: $('#ftpUser').value.trim() || 'anonymous',
    password: $('#ftpPass').value,
  };
}

$('#ftpScan').addEventListener('click', async () => {
  if (needsServer('Scanning the network')) return;
  const out = $('#scanOut');
  out.classList.remove('hidden');
  out.className = 'result';
  out.textContent = 'Scanning your LAN for a console with the GoldHEN FTP port open… (a few seconds)';
  try {
    const data = await api('/api/ps4/scan');
    const hits = data.candidates;
    if (!hits.length) {
      out.className = 'result bad';
      out.innerHTML = `No candidates on ${esc((data.subnet || []).join(', '))}.<br>
        Things to check: is the PS4 on the same Wi-Fi/LAN (not guest network)? Is it jailbroken right now with GoldHEN? Try the IP by hand — Settings → System → System Information on the console.`;
      return;
    }
    out.className = 'result good';
    out.innerHTML =
      `Scanned ${data.scanned} hosts. Candidates:<br>` +
      hits
        .map(
          (h) =>
            `<button class="btn small" data-ip="${esc(h.ip)}" style="margin:4px 6px 0 0">${esc(h.ip)}${h.likely ? ' · FTP' : ''}</button>`
        )
        .join('');
    $$('[data-ip]', out).forEach((b) =>
      b.addEventListener('click', () => {
        $('#ftpHost').value = b.dataset.ip;
        toast(`PS4 IP set to ${b.dataset.ip}`);
      })
    );
  } catch (e) {
    out.className = 'result bad';
    out.textContent = e.message;
  }
});

$('#ftpProbe').addEventListener('click', async () => {
  if (needsServer('Testing the console')) return;
  const out = $('#probeOut');
  out.classList.remove('hidden');
  out.className = 'result';
  out.textContent = 'Connecting…';
  try {
    const data = await api('/api/ps4/probe', { method: 'POST', body: ftpBody() });
    out.className = 'result good';
    out.innerHTML = `Connected to <code>${esc(data.host)}</code>. Working directory: <code>${esc(data.pwd)}</code><br>Root contains: ${data.entries.slice(0, 14).map((e) => `<code>${esc(e)}</code>`).join(' ')}`;
  } catch (e) {
    out.className = 'result bad';
    out.innerHTML = `${esc(e.message)}${e.data && e.data.hint ? `<br><br><span class="muted">${esc(e.data.hint).replace(/\n/g, '<br>')}</span>` : ''}`;
  }
});

$('#upGo').addEventListener('click', async () => {
  if (needsServer('Uploading to the console')) return;
  const file = $('#upFile').value;
  const out = $('#upOut');
  out.classList.remove('hidden');
  out.className = 'result';
  if (!file) return toast('Nothing to upload — download a PUP first.', 'bad');
  const body = {
    ...ftpBody(),
    file,
    remoteDir: $('#upDir').value.trim() || '/',
    remoteName: $('#upName').value.trim() || undefined,
  };
  const bar = $('#upBar');
  bar.className = 'bar';
  bar.style.width = '0%';
  out.textContent = `Uploading ${file} to ${body.host}:${body.port}${body.remoteDir} …`;
  $('#upGo').disabled = true;

  // fake-but-honest progress: we only get a completion from the server, so show activity
  let p = 4;
  const tick = setInterval(() => {
    p = Math.min(92, p + Math.random() * 6);
    bar.style.width = `${p}%`;
  }, 700);

  try {
    const data = await api('/api/ps4/upload', { method: 'POST', body });
    clearInterval(tick);
    bar.className = 'bar good';
    bar.style.width = '100%';
    out.className = 'result good';
    out.innerHTML = `Uploaded to <code>${esc(data.remotePath)}</code> · ${humanSize(data.bytes)} in ${(data.elapsedMs / 1000).toFixed(1)}s.` +
      (data.listing ? `<br><br>Connection is alive — then use the PS4's normal <b>Settings → System Software Update → Update from USB Storage Device</b> path. FTP only copied the file; do not use REC or Safe Mode Initialize/Reinstall.` : '');
  } catch (e) {
    clearInterval(tick);
    bar.className = 'bar bad';
    bar.style.width = '100%';
    out.className = 'result bad';
    out.innerHTML = `${esc(e.message)}${e.data && e.data.hint ? `<br><br><span class="muted">${esc(e.data.hint).replace(/\n/g, '<br>')}</span>` : ''}`;
  } finally {
    $('#upGo').disabled = false;
  }
});

/* ─────────────── host tab ─────────────── */
wireImport();

$('#copyHost').addEventListener('click', async () => {
  const url = state.hostUrl || `${location.origin}/host/`;
  try {
    await navigator.clipboard.writeText(url);
    toast('Host URL copied — type it in the PS4 browser.', 'good');
  } catch {
    toast(url);
  }
});

boot();
