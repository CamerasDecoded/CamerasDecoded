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

  window.CDUpload = {
    upload: upload,
    uploadVideo: uploadVideo,
    configured: configured,
    validate: validate,
    MAX_IMAGE_BYTES: MAX_IMAGE_BYTES,
    MAX_VIDEO_BYTES: MAX_VIDEO_BYTES
  };
})();
