// Tiny version helpers for PS4 firmware strings ("12.02", "14.00", "9.6").
// Compares numerically, dot segment by dot segment, left-padded to equal length.

function parts(v) {
  return String(v)
    .trim()
    .replace(/^fw\s*/i, '')
    .replace(/^v/i, '')
    .split('.')
    .map((x) => parseInt(x, 10) || 0);
}

// Pad "12.5" style inputs with a trailing zero so "12.50" == "12.5".
function padded(v) {
  const p = parts(v);
  if (p.length && p[p.length - 1] < 10) p[p.length - 1] = p[p.length - 1] * 10;
  return p;
}

function compare(a, b) {
  const pa = padded(a);
  const pb = padded(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function lte(a, b) {
  return compare(a, b) <= 0;
}

function gte(a, b) {
  return compare(a, b) >= 0;
}

module.exports = { parts, compare, lte, gte };
