// Firmware catalogue: loads data/firmware.json, exposes lookups and
// human-friendly status derived from the file + psn "latest" data.

const fs = require('fs');
const path = require('path');
const { compare } = require('./semver');

const DATA_FILE = path.join(__dirname, '..', 'data', 'firmware.json');

let cache = null;

function load(force) {
  if (cache && !force) return cache;
  const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  cache = raw;
  cache.firmwares = raw.firmwares
    .slice()
    .sort((a, b) => compare(b.version, a.version));
  return cache;
}

function all() {
  return load().firmwares;
}

function find(version) {
  const v = normalize(version);
  return load().firmwares.find((f) => f.version === v || f.version.replace(/^0+/, '') === v.replace(/^0+/, '')) || null;
}

function normalize(input) {
  let s = String(input || '').trim().replace(/^fw\s*/i, '').replace(/^v/i, '');
  const m = s.match(/^(\d+)(?:\.(\d+))?$/);
  if (!m) return s;
  const major = String(parseInt(m[1], 10));
  // "14.0" -> "14.00", "9" -> "9.00", and "12.5" -> "12.50" by trying trailing zeros
  if (m[2] === undefined) return `${major}.00`;
  const minor = String(parseInt(m[2], 10));
  const candidates = [`${major}.${minor.padStart(2, '0')}`, `${major}.${minor}0`];
  for (const c of candidates) {
    if (load().firmwares.some((f) => f.version === c)) return c;
  }
  return candidates[1]; // ".50"-style is the most common two-digit form
}

function kb() {
  return load().kb;
}

function meta() {
  const l = load();
  return { updated: l.updated, sources: l.sources, psn: l.psn };
}

// Status label given a firmware + optional live "latest" version from PSN.
function status(fw, latest) {
  if (!fw) return 'unknown';
  if (latest && compare(fw.version, latest) < 0) return 'behind';
  if (latest && compare(fw.version, latest) === 0) return 'current';
  if (latest && compare(fw.version, latest) > 0) return 'ahead';
  return 'archived';
}

// What the user can do with this firmware, from a jailbreak standpoint.
function jailbreakInfo(fw) {
  if (!fw) return { ok: false, reason: 'Unknown firmware.' };
  if (fw.jailbreak) {
    return {
      ok: true,
      max: kb().jailbreakMax,
      goldhen: fw.goldhen || null,
      chain: fw.chain || null,
      note: fw.note || '',
    };
  }
  return {
    ok: false,
    max: kb().jailbreakMax,
    reason:
      fw.version === kb().jailbreakMax || compare(fw.version, kb().jailbreakMax) <= 0
        ? 'No public exploit for this exact version yet.'
        : `No public exploit. Stay on ${kb().jailbreakMax} or lower.`,
  };
}

module.exports = { all, find, normalize, kb, meta, status, jailbreakInfo, load };
