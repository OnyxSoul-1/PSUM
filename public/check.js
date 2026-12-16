/* PSUM "check my USB stick" page.
   Hashes the PUP the user picks straight off the stick — in the browser, no upload —
   and compares it with the listed catalogue hash. Works as a plain file too:
   no server, no API, nothing leaves the machine. */
'use strict';

const $ = (sel) => document.querySelector(sel);

/* Used only if fwdata.js ever fails to load: the recent hashes/statuses that matter for this page. */
const FALLBACK = [
  { version: '14.04', size: 480, sysMd5: '926ea9e11965cd77fb7bcdf5581c8301', recMd5: 'ed29d3d1f7242020d799a46e490873d1', jailbreak: false },
  { version: '14.02', size: 480, sysMd5: '2acc318d7cafb18d7898754c8a97e2da', recMd5: '6abfe48f2d592e10d4977757fa9c87ee', jailbreak: true },
  { version: '14.00', size: 480, sysMd5: '8b844e5e5bb63ed19ef64b8971b400b0', recMd5: 'f6a3206393b32855b8bf533cc5a4d29a', jailbreak: true },
  { version: '13.52', size: 480, sysMd5: '2ce20d9fbb48274ceb369b40412e616c', recMd5: '2d6d6ea6b49239bc932a241ccf6b72b2', jailbreak: true },
];

function catalogue() {
  const snap = typeof window !== 'undefined' && window.PSUM_STATIC;
  return (snap && snap.firmwares) || FALLBACK;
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

function toast(msg, kind) {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast show ${kind || ''}`;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => (el.className = 'toast'), 4200);
}

function setTick(id, state, glyph) {
  const el = $(id);
  if (!el) return;
  el.className = `tick ${state || 'dim'}`;
  el.textContent = glyph || (state === 'ok' ? '✔' : state === 'bad' ? '✖' : state === 'warn' ? '!' : '•');
}

/* ── hashing ────────────────────────────────────────────────────────────
   Preferred path: the Web Worker (streams the File, keeps the tab responsive).
   If workers are blocked, fall back to the same streaming MD5 on the main thread.
   Both are local: nothing is sent over the network at any point. */
function verifyInWorker(file, onProgress) {
  return new Promise((resolve, reject) => {
    let worker;
    try {
      worker = new Worker('verify-worker.js');
    } catch (e) {
      return reject(new Error('workers blocked'));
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

async function hashHere(file, onProgress) {
  const hasher = window.PSUM_MD5();
  const reader = file.stream().getReader();
  let lastPost = 0;
  for (;;) {
    const r = await reader.read();
    if (r.done) break;
    hasher.update(r.value);
    const now = Date.now();
    if (now - lastPost > 120) {
      lastPost = now;
      onProgress(hasher.bytes);
    }
  }
  return { md5: hasher.digest(), bytes: hasher.bytes };
}

/* ── the four checks ─────────────────────────────────────────────────── */

function nameVerdict(name) {
  const exact = /^PS4UPDATE\.PUP$/.test(name);
  if (exact) return { state: 'ok', msg: 'Named exactly <code>PS4UPDATE.PUP</code>.' };
  if (/^PS4UPDATE\.PUP\.PUP$/i.test(name)) {
    return { state: 'bad', msg: `Windows added a second extension: the real name is <code>${esc(name)}</code>. Rename it to <b>PS4UPDATE</b> and let the <code>.PUP</code> be the only extension (View → Show → File name extensions).` };
  }
  if (/\.pup$/i.test(name)) {
    return { state: 'warn', msg: `This file is called <code>${esc(name)}</code>. The console only looks for <b>PS4UPDATE.PUP</b> — use the rename button below.` };
  }
  return { state: 'warn', msg: `This file has no <code>.PUP</code> extension at all (<code>${esc(name)}</code>). It may still be the right file — the hash decides — but rename it before it goes on the stick.` };
}

function catalogueLookup(md5) {
  const h = String(md5 || '').toLowerCase();
  for (const f of catalogue()) {
    if (f.sysMd5 && String(f.sysMd5).toLowerCase() === h) return { fw: f, kind: 'sys' };
    if (f.recMd5 && String(f.recMd5).toLowerCase() === h) return { fw: f, kind: 'rec' };
  }
  return null;
}

async function checkFile(file) {
  const out = $('#ckOut');
  const bar = $('#ckBar');
  const dz = $('#dropzone');
  if (!file) return;

  out.classList.remove('hidden');
  out.className = 'result';
  bar.className = 'bar';
  bar.style.width = '0%';
  dz.classList.add('busy');
  setTick('#t1', 'dim', '…');

  out.innerHTML = `<b>${esc(file.name)}</b> · ${humanSize(file.size)}<br>
    <span class="muted tiny">Reading it in your browser and computing the MD5 — nothing is uploaded. A 480 MB file takes a few seconds.</span>`;

  const onProgress = (bytes) => {
    const pct = file.size ? (bytes / file.size) * 100 : 0;
    bar.style.width = `${pct}%`;
    out.innerHTML = `<b>${esc(file.name)}</b> · ${humanSize(file.size)}<br>
      <span class="muted">Hashing… ${humanSize(bytes)} of ${humanSize(file.size)} (${pct.toFixed(0)}%). Nothing is being uploaded.</span>`;
  };

  let got;
  try {
    try {
      got = await verifyInWorker(file, onProgress);
    } catch (e) {
      got = await hashHere(file, onProgress);
    }
  } catch (e) {
    dz.classList.remove('busy');
    bar.className = 'bar bad';
    out.className = 'result bad';
    out.innerHTML = `Could not read the file: ${esc(e.message)}.<br><br>
      If you picked it from a <b>network drive</b> or an <b>SD card reader</b>, copy it to the PC first and try again
      (the file must be readable in one go). This is a browser limitation, not a problem with your PUP.`;
    setTick('#t1', 'bad', '✖');
    return;
  }

  dz.classList.remove('busy');
  bar.className = 'bar';
  bar.style.width = '100%';

  const hit = catalogueLookup(got.md5);
  const name = nameVerdict(file.name);
  if (hit && name.state !== 'ok' && (hit.kind === 'rec' || hit.fw.jailbreak !== true)) {
    name.msg += hit.kind === 'rec'
      ? ' A correct name would not make a REC image suitable for a normal update.'
      : ' Renaming cannot make this unsupported firmware safe for homebrew.';
  }
  setTick('#t2', name.state);
  setTick('#t4', 'dim', '•');

  const rows = [];
  rows.push(`<div class="bigname">${esc(file.name)} · ${humanSize(got.bytes)}</div>`);
  rows.push(`<div class="slot" style="margin-top:10px"><div class="k">md5 of the file you picked</div><div class="v">${esc(got.md5)}</div></div>`);

  let headline;
  let kindClass;
  let secondSlot = '';

  if (hit) {
    const fw = hit.fw;
    const isSys = hit.kind === 'sys';
    const isPubliclyJailbreakable = fw.jailbreak === true;

    if (isSys && isPubliclyJailbreakable) {
      headline = `✅ MD5 matches the listed ${esc(fw.version)} SYS PUP — supported target`;
      kindClass = 'ok';
      setTick('#t1', 'ok', '✔');
      rows.push(`<div class="verdict" style="margin-top:12px">
        The file's MD5 matches the catalogue's expected <b>${esc(fw.version)} SYS update</b> entry, not the recovery image, and the catalogue lists this version as publicly jailbreakable.
        <br><span class="muted tiny">This is a match against the listed MD5, not a Sony signature check. The PS4 still cannot install an older version over a newer one.</span>
      </div>`);
    } else if (isSys) {
      const cap = (typeof window !== 'undefined' && window.PSUM_STATIC && window.PSUM_STATIC.kb && window.PSUM_STATIC.kb.jailbreakMax) || '14.02';
      headline = `⚠ MD5 matches the listed ${esc(fw.version)} SYS PUP — no public jailbreak`;
      kindClass = 'warn';
      setTick('#t1', 'warn', '!');
      rows.push(`<div class="verdict" style="margin-top:12px">
        The file matches the catalogue's expected MD5 for ${esc(fw.version)} SYS, but the catalogue does <b>not</b> list a public jailbreak for that version.
        A private demo is not a public host or a release you can use. The current public ceiling is <b>${esc(cap)}</b>.
        <br><br>If you want to keep homebrew/GoldHEN, <b>do not install this version</b>. Stay on your current jailbreakable firmware or choose a supported SYS PUP.
      </div>`);
    } else {
      headline = `⚠ MD5 matches the ${esc(fw.version)} <b>REC</b> (recovery) PUP — not for a normal update`;
      kindClass = 'warn';
      setTick('#t1', 'warn', '!');
      rows.push(`<div class="verdict" style="margin-top:12px">
        The file matches the catalogue's expected MD5 for the <b>recovery</b> image for ${esc(fw.version)}, not the normal update.
        In <b>Settings → System Software Update</b> the console will usually ignore it; REC is what Safe Mode
        <i>Initialize → Reinstall System Software</i> wants — and that one <b>wipes the console</b>. You don't want that.
        <br><br>Download the <b>SYS</b> ${esc(fw.version)} file instead (md5 <code>${esc(fw.sysMd5)}</code>).
      </div>`);
    }
  } else {
    setTick('#t1', 'bad', '✖');
    headline = '❌ PSUM cannot identify this file from its listed hashes — do not install it yet';
    kindClass = 'bad';
    rows.push(`<div class="verdict" style="margin-top:12px">
      Its hash does not match a SYS or REC entry in the current catalogue. It may be incomplete, an older version not listed, or the wrong file. Do not install it until identified.<br>
      Common possibilities:
      <ol class="steps2">
        <li><b>The download stopped early.</b> The 14.02 SYS file is about <b>480 MB</b>. A much smaller file is incomplete; a hash mismatch always means stop.</li>
        <li><b>It is a different version.</b> Older PUP, beta, or a different console's file. The console cannot downgrade to an older version.</li>
        <li><b>It is a “custom firmware” PUP</b> from a video or a forum. Modified files are rejected by Sony's updater; delete it.</li>
        <li><b>It is not a PUP at all</b> — a zip/rar that still has the same name, or an HTML error page saved with a .PUP name.</li>
      </ol>
    </div>`);
    const target = catalogue().find((f) => f.version === '14.02' && f.sysMd5);
    if (target) rows.push(`<div class="slot bad" style="margin-top:10px"><div class="k">14.02 SYS hash to expect</div><div class="v">${esc(target.sysMd5)}</div></div>`);
  }

  rows.push(`<div class="verdict" style="margin-top:14px"><b>Name check:</b> ${name.msg}</div>`);

  const wrap = document.createElement('div');
  wrap.className = 'verdict';
  wrap.style.marginTop = '12px';
  wrap.innerHTML = `
    <div class="mega ${kindClass}">${headline}</div>
    ${rows.join('')}
    <div class="pair">
      <div class="slot"><div class="k">folder path it must sit in</div><div class="v">X:\\PS4\\UPDATE\\PS4UPDATE.PUP</div>
        <div class="muted tiny" style="margin-top:6px">X: is your stick's letter — F: in your screenshot. Capitals, straight at the root, nothing in between.</div></div>
      <div class="slot ${hit && hit.kind === 'sys' && hit.fw.jailbreak === true && name.state === 'ok' ? 'ok' : hit && hit.kind === 'sys' && hit.fw.jailbreak !== true ? 'warn' : ''}"><div class="k">what to do now</div>
        <div style="margin-top:6px;font-size:13.5px">${
          hit && hit.kind === 'sys' && hit.fw.jailbreak === true && name.state === 'ok'
            ? 'Nothing left to fix on the stick. Eject it, plug it into the PS4, Settings → System Software Update → Update from USB Storage Device.'
            : hit && hit.kind === 'sys' && hit.fw.jailbreak === true
            ? 'Rename the file to exactly PS4UPDATE.PUP (button below), keep it in PS4\\UPDATE\\, then eject.'
            : hit && hit.kind === 'sys'
            ? 'The MD5 matches a SYS entry, but this version has no public jailbreak. Do not install it if you want to keep homebrew.'
            : 'Do not install this file. Get the correct 14.02 SYS PUP and check it here again.'
        }</div></div>
    </div>
  `;

  // If the name is wrong but the content is right, offer the correctly named copy
  if (hit && hit.kind === 'sys' && hit.fw.jailbreak === true && name.state !== 'ok') {
    const a = document.createElement('a');
    a.className = 'btn primary';
    a.style.marginTop = '14px';
    a.style.display = 'inline-block';
    a.href = URL.createObjectURL(file);
    a.download = 'PS4UPDATE.PUP';
    a.textContent = 'save a correctly named copy (PS4UPDATE.PUP)';
    wrap.appendChild(a);
    const hint = document.createElement('div');
    hint.className = 'muted tiny';
    hint.style.marginTop = '8px';
    hint.textContent = 'Save it over the old file in F:\\PS4\\UPDATE\\ (say “yes” to replace), then eject the stick.';
    wrap.appendChild(hint);
  } else if (hit && hit.kind === 'sys' && hit.fw.jailbreak === true) {
    const a = document.createElement('a');
    a.className = 'btn ghost';
    a.style.marginTop = '14px';
    a.style.display = 'inline-block';
    a.href = 'update.html';
    a.textContent = 'show me the three minutes after this →';
    wrap.appendChild(a);
  }

  out.className = `result ${kindClass === 'ok' ? 'good' : kindClass === 'bad' ? 'bad' : ''}`;
  out.innerHTML = '';
  out.appendChild(wrap);

  toast(
    kindClass === 'ok' ? 'Listed supported SYS MD5 match — check the USB path' : kindClass === 'bad' ? 'PSUM cannot identify this file — do not install it yet' : hit && hit.kind === 'sys' && hit.fw.jailbreak !== true ? 'Listed SYS MD5 match, but no public jailbreak for this firmware' : 'Listed file match, but check the type/name',
    kindClass === 'ok' ? 'good' : kindClass === 'bad' ? 'bad' : ''
  );
}

/* ── wiring ─────────────────────────────────────────────────────────── */
(function wire() {
  const dz = $('#dropzone');
  const pick = $('#filePick');
  $('#pickBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    pick.click();
  });
  dz.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    pick.click();
  });
  pick.addEventListener('change', () => {
    if (pick.files && pick.files[0]) checkFile(pick.files[0]);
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
    if (f) checkFile(f);
  });

  // test hook for the jsdom suite
  if (typeof window !== 'undefined') window.__checkFile = (f) => checkFile(f);
})();
