/* MD5 (RFC 1321), streaming, dependency-free.
   Works as a browser global (window.PSUM_MD5), a worker importScripts() target,
   and a CommonJS module (for the test suite). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PSUM_MD5 = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var S = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
  ];
  var K = new Int32Array(64);
  for (var i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;

  function wordHex(w) {
    var s = '';
    for (var i = 0; i < 4; i++) {
      s += ((w >>> (i * 8)) & 0xff).toString(16).padStart(2, '0');
    }
    return s;
  }

  return function createMd5() {
    var a0 = 0x67452301 | 0;
    var b0 = 0xefcdab89 | 0;
    var c0 = 0x98badcfe | 0;
    var d0 = 0x10325476 | 0;

    var block = new Uint8Array(64);
    var blockLen = 0;
    var total = 0;
    var M = new Uint32Array(16);
    var done = false;

    function process(bytes, off) {
      for (var i = 0; i < 16; i++) {
        var j = off + (i << 2);
        M[i] = bytes[j] | (bytes[j + 1] << 8) | (bytes[j + 2] << 16) | (bytes[j + 3] << 24);
      }
      var A = a0, B = b0, C = c0, D = d0;
      for (var n = 0; n < 64; n++) {
        var F, g;
        if (n < 16) {
          F = (B & C) | (~B & D);
          g = n;
        } else if (n < 32) {
          F = (D & B) | (~D & C);
          g = (5 * n + 1) & 15;
        } else if (n < 48) {
          F = B ^ C ^ D;
          g = (3 * n + 5) & 15;
        } else {
          F = C ^ (B | ~D);
          g = (7 * n) & 15;
        }
        var tmp = (A + F + K[n] + M[g]) | 0;
        A = D;
        D = C;
        C = B;
        var s = S[n];
        B = (B + ((tmp << s) | (tmp >>> (32 - s)))) | 0;
      }
      a0 = (a0 + A) | 0;
      b0 = (b0 + B) | 0;
      c0 = (c0 + C) | 0;
      d0 = (d0 + D) | 0;
    }

    function update(chunk) {
      if (done) throw new Error('md5: update() after digest()');
      var len = chunk.length;
      if (!len) return;
      total += len;
      var off = 0;
      if (blockLen) {
        var need = 64 - blockLen;
        var take = len < need ? len : need;
        block.set(chunk.subarray(0, take), blockLen);
        blockLen += take;
        off = take;
        if (blockLen === 64) {
          process(block, 0);
          blockLen = 0;
        }
      }
      while (off + 64 <= len) {
        process(chunk, off);
        off += 64;
      }
      if (off < len) {
        block.set(chunk.subarray(off), 0);
        blockLen = len - off;
      }
    }

    function digest() {
      if (done) throw new Error('md5: digest() already called');
      done = true;
      var bitLo = (total * 8) >>> 0;
      var bitHi = Math.floor(total / 536870912) >>> 0; // total*8 / 2^32
      var padLen = blockLen < 56 ? 64 - blockLen : 128 - blockLen;
      var pad = new Uint8Array(padLen);
      pad[0] = 0x80;
      var dv = new DataView(pad.buffer);
      dv.setUint32(padLen - 8, bitLo, true);
      dv.setUint32(padLen - 4, bitHi, true);
      // feed the padding through the raw path: update() is closed once digesting
      var len = pad.length;
      var off = 0;
      if (blockLen) {
        var need = 64 - blockLen;
        var take = len < need ? len : need;
        block.set(pad.subarray(0, take), blockLen);
        blockLen += take;
        off = take;
        if (blockLen === 64) {
          process(block, 0);
          blockLen = 0;
        }
      }
      while (off + 64 <= len) {
        process(pad, off);
        off += 64;
      }
      if (off < len) {
        block.set(pad.subarray(off), 0);
        blockLen = len - off;
      }
      return wordHex(a0) + wordHex(b0) + wordHex(c0) + wordHex(d0);
    }

    return {
      update: update,
      digest: digest,
      get bytes() {
        return total;
      },
    };
  };
});
