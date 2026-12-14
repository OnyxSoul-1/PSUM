/* PSUM "check my USB stick" page.
   Hashes the PUP the user picks straight off the stick — in the browser, no upload —
   and compares it with the real catalogue hash. Works as a plain file too:
   no server, no API, nothing leaves the machine. */
'use strict';

const $ = (sel) => document.querySelector(sel);

/* Used only if fwdata.js ever fails to load: the two hashes that matter for this page. */
const FALLBACK = [
  { version: '14.00', size: 480, sysMd5: '8b844e5e5bb63ed19ef64b8971b400b0', recMd5: 'f6a3206393b32855b8bf533cc5a4d29a' },
  { version: '13.52', size: 480, sysMd5: '2ce20d9fbb48274ceb369b40412e616c', recMd5: '2d6d6ea6b49239bc932a241ccf6b72b2' },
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

    if (isSys) {
      headline = `✅ This is the real ${esc(fw.version)} SYS PUP — good to install`;
      kindClass = 'ok';
      setTick('#t1', 'ok', '✔');
      rows.push(`<div class="verdict" style="margin-top:12px">
        <b>Every byte is correct.</b> It is the <b>official ${esc(fw.version)} update</b> (not a recovery image), it is complete,
        and it is the file Sony's updater expects.
        <br><span class="muted tiny">A matching MD5 is proof of completeness — a half-downloaded file can never hash to this,
        so there is nothing left to doubt about the file itself.</span>
      </div>`);
    } else {
      headline = `⚠ This is the ${esc(fw.version)} <b>REC</b> (recovery) PUP — not the one for a normal update`;
      kindClass = 'warn';
      setTick('#t1', 'warn', '!');
      rows.push(`<div class="verdict" style="margin-top:12px">
        The file is genuine and complete, but it is the <b>recovery</b> image for ${esc(fw.version)}, not the normal update.
        In <b>Settings → System Software Update</b> the console will usually ignore it; REC is what Safe Mode
        <i>Initialize → Reinstall System Software</i> wants — and that one <b>wipes the console</b>. You don't want that.
        <br><br>Download the <b>SYS</b> ${esc(fw.version)} file instead (md5 <code>${esc(fw.sysMd5)}</code>) and put that on the stick.
      </div>`);
    }
  } else {
    setTick('#t1', 'bad', '✖');
    headline = '❌ This is not a genuine PS4 firmware image — do not put it on the console';
    kindClass = 'bad';
    rows.push(`<div class="verdict" style="margin-top:12px">
      Its hash is not in the catalogue at all, so it is <b>not</b> any 14.00 or 13.52 PUP (SYS or REC), and not the patch file either.<br>
      Real possibilities, in the order they actually happen:
      <ol class="steps2">
        <li><b>The download stopped early.</b> Check the size — 14.00 SYS is <b>480 MB / 491,535 KB</b>. Anything smaller (478.1 MB, 431 MB…) is a partial file.</li>
        <li><b>It is a different version.</b> Older PUP, beta, or a different console's file. The console installs the same-or-newer only, so an old file would be refused anyway.</li>
        <li><b>It is a “custom firmware” PUP</b> from a video or a forum. Those are modified, Sony's updater rejects them, and the bad ones brick. Delete it.</li>
        <li><b>It is not a PUP at all</b> — a zip/rar that still has the same name, or an HTML error page saved with a .PUP name.</li>
      </ol>
    </div>`);
    rows.push(`<div class="slot bad" style="margin-top:10px"><div class="k">what you should get instead (14.00 SYS)</div><div class="v">8b844e5e5bb63ed19ef64b8971b400b0</div></div>`);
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
      <div class="slot ${hit && hit.kind === 'sys' && name.state === 'ok' ? 'ok' : ''}"><div class="k">what to do now</div>
        <div style="margin-top:6px;font-size:13.5px">${
          hit && hit.kind === 'sys' && name.state === 'ok'
            ? 'Nothing left to fix on the stick. Eject it, plug it into the PS4, Settings → System Software Update → Update from USB Storage Device.'
            : hit && hit.kind === 'sys'
            ? 'Rename the file to exactly PS4UPDATE.PUP (button below), keep it in PS4\\UPDATE\\, then eject.'
            : 'Do not install this file. Go back to the PSUM download page, get the 14.00 SYS PUP, and check it here again.'
        }</div></div>
    </div>
  `;

  // If the name is wrong but the content is right, offer the correctly named copy
  if (hit && name.state !== 'ok') {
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
  } else if (hit && hit.kind === 'sys') {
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
    kindClass === 'ok' ? 'Genuine PUP — the stick is ready' : kindClass === 'bad' ? 'This file is not a real PUP — do not install it' : 'Real file, but check the type/name',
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
