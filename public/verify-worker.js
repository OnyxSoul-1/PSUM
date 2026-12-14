/* Streams a dropped File through MD5 without ever holding it all in memory.
   Works with or without a PSUM server: the File never leaves the browser. */
importScripts('md5.js');

self.onmessage = function (e) {
  var msg = e.data || {};
  if (msg.type !== 'verify' || !msg.file) return;
  var file = msg.file;
  var hasher = self.PSUM_MD5();
  var reader = file.stream().getReader();
  var lastPost = 0;

  function pump() {
    return reader.read().then(function (r) {
      if (r.done) {
        self.postMessage({ type: 'done', md5: hasher.digest(), bytes: hasher.bytes });
        return;
      }
      hasher.update(r.value);
      var now = Date.now();
      if (now - lastPost > 120) {
        lastPost = now;
        self.postMessage({ type: 'progress', bytes: hasher.bytes });
      }
      return pump();
    });
  }

  pump().catch(function (err) {
    self.postMessage({ type: 'error', message: String((err && err.message) || err) });
  });
};
