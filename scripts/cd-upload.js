/* ================================================================
   cd-upload.js — shared image upload for Cameras Decoded.
   Cloudinary unsigned uploads (browser-direct, no server needed).
   Replaces the per-page ImgBB uploads (migrated 2026-10-14).

   Usage:
     CDUpload.upload(fileOrBlob[, filename[, onProgress]])
       -> Promise<{ url, publicId }> (promise.abort() cancels)
     onProgress(percent 0-100) fires from real bytes sent (XHR).
     Rejects with an Error on failure or when not configured.

   CLOUD_NAME and UPLOAD_PRESET are public identifiers (they ship
   in client code by design); the account API secret is never here.

   SECURITY (2026-12-31, audit SEC-009/SEC-023): every file is
   type- and size-checked here before a byte leaves the phone.
   This is a client guardrail, not the enforcement layer — anyone
   can call the unsigned preset directly, so the preset itself
   must stay restricted in the Cloudinary console (allowed
   formats, folder, disallow public ID, unique filename,
   overwrite off). Signed uploads would need a server to hold
   the API secret; CD has no server, and the secret must never
   ship in client code.
   ================================================================ */
(function () {
  var CLOUD_NAME = "l8tkygij";
  var UPLOAD_PRESET = "cd_unsigned";

  /* Accepted types. SVG is deliberately absent: it is a scriptable
     document, not a photo. HEIC/HEIF stay — iPhones shoot them and
     Cloudinary converts on delivery. */
  var IMAGE_TYPES = {
    "image/jpeg": 1, "image/png": 1, "image/webp": 1, "image/gif": 1,
    "image/heic": 1, "image/heif": 1, "image/avif": 1
  };
  var VIDEO_TYPES = {
    "video/mp4": 1, "video/quicktime": 1, "video/webm": 1
  };
  var IMAGE_EXTS = { jpg: 1, jpeg: 1, png: 1, webp: 1, gif: 1, heic: 1, heif: 1, avif: 1 };
  var VIDEO_EXTS = { mp4: 1, mov: 1, webm: 1 };

  /* Size caps. Images: a full-size phone JPEG or a Deliver export
     fits under 20 MB; anything bigger is a RAW/TIFF in disguise or
     abuse. Video: 100 MB is Cloudinary's single-request ceiling —
     larger files need chunked upload, which this module does not
     do, so they would fail at Cloudinary anyway. */
  var MAX_IMAGE_BYTES = 20 * 1024 * 1024;
  var MAX_VIDEO_BYTES = 100 * 1024 * 1024;

  function configured() {
    return CLOUD_NAME.indexOf("__") !== 0 && UPLOAD_PRESET.indexOf("__") !== 0;
  }

  function extOf(name) {
    var m = /\.([A-Za-z0-9]+)$/.exec(String(name || ""));
    return m ? m[1].toLowerCase() : "";
  }

  /* Returns an error string, or null when the file may upload.
     Some Android pickers hand over files with an empty type, so an
     empty type falls back to the filename extension; a present
     type must match the allowlist exactly. */
  function validate(file, kind, filename) {
    if (!file || typeof file.size !== "number") return "No file selected.";
    if (file.size === 0) return "That file is empty — pick another.";
    var isVideo = kind === "video";
    var max = isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
    if (file.size > max) {
      return isVideo
        ? "That clip is over 100 MB — trim or export it smaller, then try again."
        : "That photo is over 20 MB — export a JPEG under 20 MB, then try again.";
    }
    var type = String(file.type || "").toLowerCase().split(";")[0].trim();
    var types = isVideo ? VIDEO_TYPES : IMAGE_TYPES;
    if (type) {
      if (!types[type]) {
        return isVideo
          ? "Only MP4, MOV, or WebM clips can upload."
          : "Only JPEG, PNG, WebP, GIF, HEIC, or AVIF photos can upload.";
      }
      return null;
    }
    var ext = extOf(filename || file.name);
    var exts = isVideo ? VIDEO_EXTS : IMAGE_EXTS;
    if (!exts[ext]) {
      return isVideo
        ? "Only MP4, MOV, or WebM clips can upload."
        : "Only JPEG, PNG, WebP, GIF, HEIC, or AVIF photos can upload.";
    }
    return null;
  }

  function post(file, filename, kind, onProgress) {
    var form = new FormData();
    if (filename) form.append("file", file, filename);
    else form.append("file", file);
    form.append("upload_preset", UPLOAD_PRESET);
    var xhr = new XMLHttpRequest();
    var promise = new Promise(function (resolve, reject) {
      xhr.open("POST", "https://api.cloudinary.com/v1_1/" + CLOUD_NAME + "/" + kind + "/upload");
      if (onProgress && xhr.upload) {
        xhr.upload.onprogress = function (e) {
          if (e.lengthComputable && e.total > 0) {
            try { onProgress(Math.min(100, Math.round(e.loaded / e.total * 100))); } catch (err) {}
          }
        };
      }
      xhr.onload = function () {
        var json = null;
        try { json = JSON.parse(xhr.responseText); } catch (e) {}
        if (!json || !json.secure_url) {
          /* Surface Cloudinary's own reason (format/size/preset) so a
             rejection is diagnosable instead of a bare "try again". */
          var msg = json && json.error && json.error.message;
          reject(new Error(msg ? "Upload rejected: " + msg : "Upload failed — try again."));
          return;
        }
        if (onProgress) { try { onProgress(100); } catch (e) {} }
        resolve({ url: json.secure_url, publicId: json.public_id || null, duration: json.duration || null });
      };
      xhr.onerror = function () { reject(new Error("Upload failed — try again.")); };
      xhr.onabort = function () { reject(new Error("Upload cancelled.")); };
      xhr.send(form);
    });
    promise.abort = function () { try { xhr.abort(); } catch (e) {} };
    return promise;
  }

  function upload(file, filename, onProgress) {
    if (!configured()) {
      return Promise.reject(new Error("Uploads are not configured on this build."));
    }
    var err = validate(file, "image", filename);
    if (err) return Promise.reject(new Error(err));
    return post(file, filename, "image", onProgress);
  }

  /* Video uploads (Deliver galleries). Same unsigned preset, the
     /video/upload endpoint. Resolves { url, publicId, duration }. */
  function uploadVideo(file, filename, onProgress) {
    if (!configured()) {
      return Promise.reject(new Error("Uploads are not configured on this build."));
    }
    var err = validate(file, "video", filename);
    if (err) return Promise.reject(new Error(err));
    return post(file, filename, "video", onProgress);
  }


  /* ---- Video preparation: duration probe, poster frame, and
     best-effort client-side compression before upload ----
     Compression re-encodes in the browser (canvas + MediaRecorder)
     at 1280px max / ~2.5 Mbps when a clip is oversized (>25 MB or
     wider/taller than 1920). It runs in real time, so the caller
     shows status; any failure falls back to the original file
     when that fits the 100 MB ceiling. No server, no spend.
     Delivery-side compression (Cloudinary q_auto/w_1280) is
     applied by the player regardless. */
  function probeVideo(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var v = document.createElement("video");
      v.muted = true; v.playsInline = true; v.preload = "metadata"; v.src = url;
      var done = false;
      function finish(err, meta) {
        if (done) return; done = true;
        try { v.removeAttribute("src"); v.load(); } catch (e) {}
        URL.revokeObjectURL(url);
        if (err) reject(err); else resolve(meta);
      }
      var timer = setTimeout(function () { finish(new Error("That clip could not be read. Export it as MP4, MOV, or WebM and try again.")); }, 20000);
      v.onloadedmetadata = function () {
        var meta = { duration: v.duration || 0, width: v.videoWidth || 0, height: v.videoHeight || 0, posterBlob: null };
        var seekTo = Math.min(1, Math.max(0, (meta.duration || 2) / 2));
        var grabbed = false;
        function grab() {
          if (grabbed) return; grabbed = true;
          try {
            var scale = Math.min(1, 720 / Math.max(1, meta.width));
            var c = document.createElement("canvas");
            c.width = Math.max(2, Math.round(meta.width * scale));
            c.height = Math.max(2, Math.round(meta.height * scale));
            c.getContext("2d").drawImage(v, 0, 0, c.width, c.height);
            if (c.toBlob) {
              c.toBlob(function (blob) { clearTimeout(timer); meta.posterBlob = blob || null; finish(null, meta); }, "image/jpeg", 0.82);
              return;
            }
          } catch (e) {}
          clearTimeout(timer); finish(null, meta);
        }
        v.onseeked = grab;
        setTimeout(grab, 2500);
        try { v.currentTime = seekTo; } catch (e) { grab(); }
      };
      v.onerror = function () { clearTimeout(timer); finish(new Error("That clip could not be read. Export it as MP4, MOV, or WebM and try again.")); };
    });
  }

  function transcodeVideo(file, meta, onStatus) {
    return new Promise(function (resolve, reject) {
      if (typeof MediaRecorder === "undefined") { reject(new Error("no-recorder")); return; }
      var url = URL.createObjectURL(file);
      var v = document.createElement("video");
      v.playsInline = true; v.preload = "auto"; v.src = url;
      var stream = null;
      try { stream = v.captureStream ? v.captureStream() : (v.mozCaptureStream ? v.mozCaptureStream() : null); } catch (e) {}
      if (!stream) { URL.revokeObjectURL(url); reject(new Error("no-capture")); return; }
      var scale = Math.min(1, 1280 / Math.max(1, meta.width), 1280 / Math.max(1, meta.height));
      var w = Math.max(2, Math.round(meta.width * scale / 2) * 2);
      var h = Math.max(2, Math.round(meta.height * scale / 2) * 2);
      var canvas = document.createElement("canvas"); canvas.width = w; canvas.height = h;
      var ctx = canvas.getContext("2d");
      var canvasStream = canvas.captureStream ? canvas.captureStream(30) : null;
      if (!canvasStream) { URL.revokeObjectURL(url); reject(new Error("no-canvas-stream")); return; }
      var tracks = canvasStream.getVideoTracks();
      /* Carry audio through WebAudio without playing it aloud;
         fall back to the element stream's audio track. */
      var audioCtx = null;
      try {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (AC) {
          audioCtx = new AC();
          var src = audioCtx.createMediaElementSource(v);
          var dest = audioCtx.createMediaStreamDestination();
          src.connect(dest);
          tracks = tracks.concat(dest.stream.getAudioTracks());
        }
      } catch (e) { audioCtx = null; }
      if (!audioCtx) tracks = tracks.concat(stream.getAudioTracks());
      var mime = "";
      ["video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"].forEach(function (m) {
        if (!mime && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) mime = m;
      });
      var rec;
      try {
        rec = new MediaRecorder(new MediaStream(tracks), mime
          ? { mimeType: mime, videoBitsPerSecond: 2500000, audioBitsPerSecond: 128000 }
          : { videoBitsPerSecond: 2500000, audioBitsPerSecond: 128000 });
      } catch (e) { URL.revokeObjectURL(url); reject(e); return; }
      var chunks = [], settled = false, raf = 0;
      function cleanup() {
        cancelAnimationFrame(raf);
        try { v.pause(); v.removeAttribute("src"); v.load(); } catch (e) {}
        if (audioCtx) { try { audioCtx.close(); } catch (e) {} }
        URL.revokeObjectURL(url);
      }
      function fail(err) { if (settled) return; settled = true; cleanup(); reject(err); }
      var deadline = setTimeout(function () { fail(new Error("compression-timeout")); }, (meta.duration + 25) * 1000);
      rec.ondataavailable = function (e) { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onerror = function () { clearTimeout(deadline); fail(new Error("compression-failed")); };
      rec.onstop = function () {
        clearTimeout(deadline);
        if (settled) return; settled = true;
        var type = (rec.mimeType || mime || "video/webm").split(";")[0];
        var blob = new Blob(chunks, { type: type });
        cleanup();
        resolve({ blob: blob, type: type });
      };
      function draw() {
        try { ctx.drawImage(v, 0, 0, w, h); } catch (e) {}
        if (onStatus && meta.duration > 0) {
          onStatus("Compressing on your phone… " + Math.min(99, Math.round(v.currentTime / meta.duration * 100)) + "% (runs in real time)");
        }
        if (!v.ended && !settled) raf = requestAnimationFrame(draw);
      }
      v.onended = function () { try { rec.stop(); } catch (e) { fail(e); } };
      v.onerror = function () { clearTimeout(deadline); fail(new Error("compression-failed")); };
      v.oncanplay = function () {
        if (settled || rec.state !== "inactive") return;
        try {
          if (audioCtx && audioCtx.resume) audioCtx.resume();
          rec.start(1000);
          draw();
          var pr = v.play();
          if (pr && pr.catch) pr.catch(function (e) { clearTimeout(deadline); fail(e); });
        } catch (e) { clearTimeout(deadline); fail(e); }
      };
    });
  }

  /* prepareVideo(file, { maxSeconds, onStatus }) ->
     { file, filename, duration, width, height, posterBlob, compressed }
     Throws a plain-language Error for over-duration / unreadable /
     still-too-big clips. */
  async function prepareVideo(file, opts) {
    opts = opts || {};
    var maxSeconds = opts.maxSeconds || 60;
    var onStatus = typeof opts.onStatus === "function" ? opts.onStatus : null;
    if (!file || typeof file.size !== "number" || file.size === 0) throw new Error("No clip selected.");
    var typeErr = validate({ size: 1, type: file.type, name: file.name }, "video", file.name);
    if (typeErr) throw new Error(typeErr);
    var meta = await probeVideo(file);
    if (!meta.duration || !isFinite(meta.duration)) throw new Error("That clip could not be read. Export it as MP4, MOV, or WebM and try again.");
    if (meta.duration > maxSeconds + 0.5) {
      throw new Error("That clip is " + Math.round(meta.duration) + " seconds. BTS clips run " + maxSeconds + " seconds max — trim it and try again.");
    }
    var oversized = file.size > 25 * 1024 * 1024 || meta.width > 1920 || meta.height > 1920;
    if (!oversized && file.size <= MAX_VIDEO_BYTES) {
      return { file: file, filename: file.name, duration: meta.duration, width: meta.width, height: meta.height, posterBlob: meta.posterBlob, compressed: false };
    }
    if (onStatus) onStatus("Compressing on your phone… 0% (runs in real time)");
    try {
      var out = await transcodeVideo(file, meta, onStatus);
      if (out.blob.size > 0 && out.blob.size < file.size && out.blob.size <= MAX_VIDEO_BYTES) {
        var ext = out.type === "video/mp4" ? "mp4" : "webm";
        var base = String(file.name || "bts-clip").replace(/\.[A-Za-z0-9]+$/, "");
        return { file: out.blob, filename: base + "-compressed." + ext, duration: meta.duration, width: meta.width, height: meta.height, posterBlob: meta.posterBlob, compressed: true };
      }
      throw new Error("compression-not-smaller");
    } catch (e) {
      if (file.size <= MAX_VIDEO_BYTES) {
        if (onStatus) onStatus("Compression was not available here — uploading the original clip.");
        return { file: file, filename: file.name, duration: meta.duration, width: meta.width, height: meta.height, posterBlob: meta.posterBlob, compressed: false };
      }
      throw new Error("That clip is over 100 MB and could not be compressed here — export it at 1080p or smaller, then try again.");
    }
  }

  window.CDUpload = {
    upload: upload,
    uploadVideo: uploadVideo,
    prepareVideo: prepareVideo,
    configured: configured,
    validate: validate,
    MAX_IMAGE_BYTES: MAX_IMAGE_BYTES,
    MAX_VIDEO_BYTES: MAX_VIDEO_BYTES
  };
})();
