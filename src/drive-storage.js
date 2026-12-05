'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MIME_TYPES = {
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.txt': 'text/plain'
};

function createDriveStorage(driveApi, folderId) {
  if (!driveApi) throw new Error('Google Drive API client belum dibuat.');

  async function createStorageFolder(name = 'Mr Sanis Class Storage') {
    const response = await driveApi.files.create({
      requestBody: {
        name,
        mimeType: 'application/vnd.google-apps.folder'
      },
      fields: 'id,name,webViewLink',
      supportsAllDrives: true
    });
    return response.data;
  }

  async function uploadFile(localFilePath, options = {}) {
    const absolutePath = path.resolve(localFilePath);
    const stat = await fs.promises.stat(absolutePath).catch(() => null);
    if (!stat || !stat.isFile()) throw new Error(`File tidak ditemukan: ${absolutePath}`);

    const name = options.name || path.basename(absolutePath);
    const extension = path.extname(name).toLowerCase();
    const mimeType = options.mimeType || MIME_TYPES[extension] || 'application/octet-stream';
    const parentId = options.folderId || folderId;
    if (!parentId) {
      throw new Error('DRIVE_FOLDER_ID belum diatur. Buat folder melalui npm run drive:folder.');
    }

    const response = await driveApi.files.create({
      requestBody: {
        name,
        parents: [parentId],
        description: options.description || 'File dari Mr. Sani\'s Class'
      },
      media: {
        mimeType,
        body: fs.createReadStream(absolutePath)
      },
      fields: 'id,name,mimeType,size,webViewLink,webContentLink',
      supportsAllDrives: true
    });

    const file = response.data;
    return {
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      size: file.size,
      url: file.webViewLink || `https://drive.google.com/file/d/${file.id}/view`,
      downloadUrl: file.webContentLink || ''
    };
  }

  return { createStorageFolder, uploadFile };
}

module.exports = { createDriveStorage };
