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
   ================================================================ */
(function () {
  var CLOUD_NAME = "l8tkygij";
  var UPLOAD_PRESET = "cd_unsigned";

  function configured() {
    return CLOUD_NAME.indexOf("__") !== 0 && UPLOAD_PRESET.indexOf("__") !== 0;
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
        if (!json || !json.secure_url) { reject(new Error("Upload failed \u2014 try again.")); return; }
        if (onProgress) { try { onProgress(100); } catch (e) {} }
        resolve({ url: json.secure_url, publicId: json.public_id || null, duration: json.duration || null });
      };
      xhr.onerror = function () { reject(new Error("Upload failed \u2014 try again.")); };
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
    return post(file, filename, "image", onProgress);
  }

  /* Video uploads (Deliver galleries). Same unsigned preset, the
     /video/upload endpoint. Resolves { url, publicId, duration }. */
  function uploadVideo(file, filename, onProgress) {
    if (!configured()) {
      return Promise.reject(new Error("Uploads are not configured on this build."));
    }
    return post(file, filename, "video", onProgress);
  }

  window.CDUpload = { upload: upload, uploadVideo: uploadVideo, configured: configured };
})();
