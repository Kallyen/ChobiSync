/**
 * ChobiSync — Free Google Apps Script Bridge (v2: Unlimited Pagination + Shared Face Index)
 *
 * Cost: $0 (no credit card, no Cloudflare account, no API keys needed).
 * What's new in v2:
 *  - Unlimited photos: uses continuation tokens so 500, 1,000, or 5,000+ Drive photos ALL load.
 *  - Shared face index (_chobisync_faces.json inside the event folder):
 *      Guest #1 indexes new photos once; every guest after matches ALL photos in < 1 second!
 *  - Security: ONLY serves folders shared as "Anyone with the link can view",
 *      ONLY returns thumbnails for files inside that folder,
 *      and strictly validates every 128-D face descriptor on save.
 *
 * Setup / Update (~2 minutes):
 * 1. Open https://script.google.com -> your project (or New project).
 * 2. Paste this entire file and click Save.
 * 3. Click Deploy -> New deployment (or Manage deployments -> Edit -> New version) -> Web app.
 * 4. Execute as: Me | Who has access: Anyone
 * 5. Copy the Web App URL (ends with /exec).
 */

var FACE_INDEX_NAME = '_chobisync_faces_v2.json';
var PAGE_SIZE = 120;

function doGet(e) {
  var params = (e && e.parameter) ? e.parameter : {};
  var action = String(params.action || 'list').toLowerCase();
  var folderId = extractId_(params.folder || '');

  if (!folderId) {
    return json_({ ok: false, error: 'Missing ?folder=<DRIVE_FOLDER_ID> parameter.' });
  }

  try {
    var folder = DriveApp.getFolderById(folderId);
    if (!isPublicFolder_(folder)) {
      return json_({
        ok: false,
        error: 'This Drive folder is private. In Google Drive, set Share -> "Anyone with the link" (Viewer).'
      });
    }

    if (action === 'thumb') {
      return handleThumb_(folderId, extractId_(params.id || ''));
    }

    if (action === 'faces') {
      var idx = readFaceIndex_(folder);
      return json_({ ok: true, count: Object.keys(idx).length, faces: idx });
    }

    // Default: action === 'list' (supports continuation token pagination for unlimited photos)
    var token = String(params.token || '').trim();
    var files = token ? DriveApp.continueFileIterator(token) : folder.getFiles();
    var photos = [];
    while (files.hasNext() && photos.length < PAGE_SIZE) {
      var f = files.next();
      if (f.isTrashed()) continue;
      var mt = String(f.getMimeType() || '').toLowerCase();
      if (mt.indexOf('image/') !== 0) continue;
      var id = f.getId();
      photos.push({
        id: id,
        name: f.getName(),
        created: f.getDateCreated().getTime(),
        viewUrl: 'https://drive.google.com/file/d/' + id + '/view',
        downloadUrl: 'https://drive.google.com/uc?export=download&id=' + id,
        thumbProxy: 'https://lh3.googleusercontent.com/d/' + id + '=w560'
      });
    }

    var nextToken = files.hasNext() ? files.getContinuationToken() : null;
    return json_({
      ok: true,
      eventName: folder.getName(),
      folderUrl: folder.getUrl(),
      count: photos.length,
      nextToken: nextToken,
      photos: photos
    });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

/**
 * Merges newly computed anonymous 128-D face descriptors into _chobisync_faces.json
 * inside the public event folder. Never stores raw selfies.
 * Clients POST with Content-Type: text/plain so browsers avoid CORS preflight OPTIONS.
 */
function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '';
    if (!raw || raw.length > 250000) {
      return json_({ ok: false, error: 'Invalid payload size.' });
    }
    var payload = JSON.parse(raw);
    var folderId = extractId_(payload.folder || '');
    var entries = payload.entries || {};
    if (!folderId || typeof entries !== 'object') {
      return json_({ ok: false, error: 'Missing folder or entries.' });
    }

    var folder = DriveApp.getFolderById(folderId);
    if (!isPublicFolder_(folder)) {
      return json_({ ok: false, error: 'Folder is not public.' });
    }

    var keys = Object.keys(entries);
    if (!keys.length || keys.length > 40) {
      return json_({ ok: false, error: 'Batch must have 1 to 40 photos.' });
    }

    if (!lock.tryLock(8000)) {
      return json_({ ok: false, error: 'Busy updating index; retry shortly.' });
    }

    var current = readFaceIndex_(folder);
    var added = 0;
    for (var i = 0; i < keys.length; i++) {
      var photoId = extractId_(keys[i]);
      var list = entries[keys[i]];
      if (!photoId || !Array.isArray(list) || list.length > 25) continue;

      var cleanList = [];
      var valid = true;
      for (var d = 0; d < list.length; d++) {
        var vec = list[d];
        if (!Array.isArray(vec) || vec.length !== 128) { valid = false; break; }
        var rounded = [];
        for (var j = 0; j < 128; j++) {
          var v = Number(vec[j]);
          if (!isFinite(v)) { valid = false; break; }
          rounded.push(Math.round(v * 10000) / 10000);
        }
        if (!valid) break;
        cleanList.push(rounded);
      }
      if (valid) {
        current[photoId] = cleanList;
        added++;
      }
    }

    if (added > 0) {
      writeFaceIndex_(folder, current);
    }

    return json_({ ok: true, added: added, totalIndexed: Object.keys(current).length });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

function handleThumb_(folderId, fileId) {
  if (!fileId) return json_({ ok: false, error: 'Missing ?id=<FILE_ID>.' });
  var file = DriveApp.getFileById(fileId);
  var belongs = false;
  var parents = file.getParents();
  while (parents.hasNext()) {
    if (parents.next().getId() === folderId) { belongs = true; break; }
  }
  if (!belongs) {
    return json_({ ok: false, error: 'File does not belong to this event folder.' });
  }
  var thumb = file.getThumbnail();
  if (!thumb) {
    return json_({ ok: false, error: 'Thumbnail is still processing on Google Drive.' });
  }
  var mime = thumb.getContentType() || 'image/jpeg';
  var b64 = Utilities.base64Encode(thumb.getBytes());
  return json_({ ok: true, id: fileId, dataUrl: 'data:' + mime + ';base64,' + b64 });
}

function isPublicFolder_(folder) {
  var access = folder.getSharingAccess();
  return access === DriveApp.Access.ANYONE || access === DriveApp.Access.ANYONE_WITH_LINK;
}

function readFaceIndex_(folder) {
  var iter = folder.getFilesByName(FACE_INDEX_NAME);
  if (!iter.hasNext()) return {};
  try {
    var content = iter.next().getBlob().getDataAsString('UTF-8');
    var parsed = JSON.parse(content);
    return (parsed && typeof parsed === 'object') ? parsed : {};
  } catch (e) {
    return {};
  }
}

function writeFaceIndex_(folder, obj) {
  var text = JSON.stringify(obj);
  var iter = folder.getFilesByName(FACE_INDEX_NAME);
  if (iter.hasNext()) {
    iter.next().setContent(text);
  } else {
    folder.createFile(FACE_INDEX_NAME, text, MimeType.PLAIN_TEXT);
  }
}

function extractId_(raw) {
  var s = String(raw || '').trim();
  var m = s.match(/folders\/([a-zA-Z0-9_-]{10,})/);
  if (m) return m[1];
  return s.replace(/[^a-zA-Z0-9_-]/g, '');
}

function json_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
