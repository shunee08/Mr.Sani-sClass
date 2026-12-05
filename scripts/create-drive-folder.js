'use strict';

require('dotenv').config();
const fs = require('node:fs/promises');
const path = require('node:path');
const { createGoogleAuth } = require('../src/google-auth');
const { createDriveStorage } = require('../src/drive-storage');

async function main() {
  const auth = createGoogleAuth();
  if (!auth.configured) throw new Error('Isi GOOGLE_CLIENT_ID dan GOOGLE_CLIENT_SECRET di .env.');
  await auth.loadSavedTokens();
  if (!auth.hasTokens()) throw new Error('Hubungkan Google dahulu dengan menjalankan npm start lalu buka /auth/google.');

  const driveStorage = createDriveStorage(auth.getDriveClient());
  const folder = await driveStorage.createStorageFolder();
  const envPath = path.resolve('.env');
  let envText = await fs.readFile(envPath, 'utf8');
  if (/^DRIVE_FOLDER_ID=/m.test(envText)) {
    envText = envText.replace(/^DRIVE_FOLDER_ID=.*$/m, `DRIVE_FOLDER_ID=${folder.id}`);
  } else {
    envText += `\nDRIVE_FOLDER_ID=${folder.id}\n`;
  }
  await fs.writeFile(envPath, envText);
  console.log('Folder penyimpanan Drive berhasil dibuat:');
  console.log(`Nama: ${folder.name}`);
  console.log(`ID: ${folder.id}`);
  console.log(`Link: https://drive.google.com/drive/folders/${folder.id}`);
  console.log('ID folder telah disimpan ke file .env.');
}

main().catch(error => {
  console.error('Gagal membuat folder Drive:', error.message);
  process.exitCode = 1;
});
