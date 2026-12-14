#!/usr/bin/env node
// The browser has to hash PUPs itself (static mode) — make sure its MD5 is not a
// lookalike. Compares public/md5.js against node's crypto on every awkward length
// plus chunked feeding and the RFC 1321 test vectors.
const crypto = require('crypto');
const createMd5 = require('../public/md5.js');

const sizes = [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 127, 128, 1000, 65536, 3 * 1024 * 1024];
let fail = 0;

for (const n of sizes) {
  const buf = crypto.randomBytes(n);
  const h = createMd5();
  h.update(new Uint8Array(buf));
  const got = h.digest();
  const want = crypto.createHash('md5').update(buf).digest('hex');
  if (got !== want) {
    fail++;
    console.log(`FAIL length ${n}: ${got} != ${want}`);
  }
}

// chunk boundaries must not matter
const big = crypto.randomBytes(500000);
for (const chunk of [1, 7, 64, 1000, 7919]) {
  const h = createMd5();
  for (let i = 0; i < big.length; i += chunk) h.update(new Uint8Array(big.subarray(i, i + chunk)));
  if (h.digest() !== crypto.createHash('md5').update(big).digest('hex')) {
    fail++;
    console.log(`FAIL chunk size ${chunk}`);
  }
}

// RFC 1321 vectors
const vectors = {
  '': 'd41d8cd98f00b204e9800998ecf8427e',
  a: '0cc175b9c0f1b6a831c399e269772661',
  abc: '900150983cd24fb0d6963f7d28e17f72',
  'message digest': 'f96b697d7cb7938d525a2f31aaf161d0',
  abcdefghijklmnopqrstuvwxyz: 'c3fcd3d76192e4007dfb496cca67e13b',
};
for (const [text, want] of Object.entries(vectors)) {
  const h = createMd5();
  h.update(new TextEncoder().encode(text));
  if (h.digest() !== want) {
    fail++;
    console.log(`FAIL vector "${text}"`);
  }
}

console.log(fail ? `\n${fail} md5 check(s) failed` : 'browser md5: matches node crypto on all lengths, chunkings and RFC vectors');
process.exit(fail ? 1 : 0);
