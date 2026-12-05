'use strict';

require('dotenv').config();
const { createGoogleAuth } = require('../src/google-auth');
const { createDriveStorage } = require('../src/drive-storage');

async function main() {
  const filePath = process.argv[2];
  if (!filePath) throw new Error('Cara pakai: npm run drive:upload -- "./file.pdf"');
  const auth = createGoogleAuth();
  if (!auth.configured) throw new Error('Isi GOOGLE_CLIENT_ID dan GOOGLE_CLIENT_SECRET di .env.');
  await auth.loadSavedTokens();
  if (!auth.hasTokens()) throw new Error('Hubungkan Google dahulu dengan membuka http://localhost:3000/auth/google.');
  if (!process.env.DRIVE_FOLDER_ID) throw new Error('Folder Drive belum dibuat. Jalankan npm run drive:folder.');

  const driveStorage = createDriveStorage(auth.getDriveClient(), process.env.DRIVE_FOLDER_ID);
  const result = await driveStorage.uploadFile(filePath);
  console.log('Upload berhasil:');
  console.log(`Nama: ${result.name}`);
  console.log(`Link Drive: ${result.url}`);
  console.log(`File ID: ${result.id}`);
}

main().catch(error => {
  console.error('Upload gagal:', error.message);
  process.exitCode = 1;
});
