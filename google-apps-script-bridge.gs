/**
 * ChobiSync — Free Google Apps Script Bridge for Public 4G/5G Selfie Search
 *
 * Cost: $0 (no credit card, no Cloudflare account, no API keys needed).
 * Security: ONLY serves folders shared as "Anyone with the link can view",
 * and ONLY serves thumbnails for files inside that exact public folder.
 *
 * Setup (takes ~2 minutes):
 * 1. Go to https://script.google.com and click "New project".
 * 2. Delete the starter code and paste this entire file.
 * 3. Click "Deploy" -> "New deployment" -> gear icon -> "Web app".
 * 4. Set "Execute as": Me
 *    Set "Who has access": Anyone
 * 5. Click "Deploy", authorize your Google account once, and copy the Web App URL
 *    (it ends with /exec).
 */

function doGet(e) {
  var params = (e && e.parameter) ? e.parameter : {};
  var action = String(params.action || 'list').toLowerCase();
  var folderId = extractId_(params.folder || '');

  if (!folderId) {
    return json_({ ok: false, error: 'Missing ?folder=<DRIVE_FOLDER_ID> parameter.' });
  }

  try {
    var folder = DriveApp.getFolderById(folderId);
    var access = folder.getSharingAccess();
    if (access !== DriveApp.Access.ANYONE && access !== DriveApp.Access.ANYONE_WITH_LINK) {
      return json_({
        ok: false,
        error: 'This Drive folder is private. In Google Drive, set Share -> "Anyone with the link" (Viewer).'
      });
    }

    if (action === 'thumb') {
      var fileId = extractId_(params.id || '');
      if (!fileId) return json_({ ok: false, error: 'Missing ?id=<FILE_ID>.' });
      var file = DriveApp.getFileById(fileId);

      // Verify this file actually lives inside the requested public folder.
      var belongs = false;
      var parents = file.getParents();
      while (parents.hasNext()) {
        if (parents.next().getId() === folderId) {
          belongs = true;
          break;
        }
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

    // Default: action === 'list'
    var photos = [];
    var files = folder.getFiles();
    while (files.hasNext() && photos.length < 300) {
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

    photos.sort(function (a, b) { return b.created - a.created; });

    return json_({
      ok: true,
      eventName: folder.getName(),
      folderUrl: folder.getUrl(),
      count: photos.length,
      photos: photos
    });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message ? err.message : err) });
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
