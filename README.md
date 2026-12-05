<<<<<<< HEAD
# Mr. Sani's Class — migrasi GAS ke Node.js + Google Sheets + Google Drive

Versi latihan ini memakai tiga komponen yang terpisah:

- **Backend:** Node.js (HTTP server bawaan Node.js).
- **Database:** Google Sheets yang sudah digunakan project GAS lama. Tidak dibuat database lokal dan tidak ada migrasi data ke penyimpanan lain.
- **File storage:** Google Drive. Link Drive yang dipakai aplikasi lama tetap disimpan di kolom Google Sheets. Tersedia utilitas Node.js untuk mengunggah file ke folder Drive aplikasi.

Tampilan `Index.html` dipertahankan. Logika bisnis pada `src/legacy-backend.js` juga dipertahankan sebisa mungkin melalui adapter kompatibilitas GAS.

> **Batas versi latihan:** adapter Sheets memuat snapshot tab ke memori sebelum menjalankan fungsi backend sinkron, lalu mengirim perubahan kembali ke Google Sheets. Ini menjaga pola kode GAS lama agar mudah dipelajari, tetapi tidak ideal untuk banyak server instance atau banyak penulis yang mengubah sheet secara bersamaan. Untuk produksi, operasi perlu direfaktor menjadi fungsi async dan penulisan per-range/baris.

## 1. Arsitektur yang benar

```text
Browser pengguna
    |
    | HTML + JavaScript
    | fetch('/api/namaFungsi')
    v
Node.js HTTP Server (server.js)
    |
    |-- autentikasi Google OAuth 2.0
    |
    |-- API Bridge / whitelist (src/remote-actions.js)
    |
    v
Legacy Backend (src/legacy-backend.js)
    |  Logika login, tugas, nilai, jurnal, presensi, pembinaan
    |
    v
GAS Compatibility Adapter (src/gas-compat.js)
    |
    v
Google Sheets Adapter (src/sheet-store.js)
    |
    | Google Sheets API v4
    v
Google Spreadsheet yang sudah digunakan GAS

File pendukung / dokumen / file tugas
    |
    | Google Drive API v3
    v
Folder Google Drive milik akun Google yang diotorisasi
```

### Pemetaan GAS ke Node.js

| Kode / layanan GAS | Padanan pada proyek Node.js |
|---|---|
| `doGet()` + `HtmlService` | `server.js` menyajikan `public/index.html` |
| `google.script.run.namaFungsi()` | Proxy di `public/client-api.js` mengirim `fetch()` ke `/api/namaFungsi` |
| `SpreadsheetApp` | Adapter pada `src/gas-compat.js` dan `src/sheet-store.js` |
| Google Spreadsheet | Tetap menjadi database utama melalui Google Sheets API |
| Link Google Drive pada materi/tugas/pengumpulan | Tetap disimpan sebagai teks URL dalam Google Sheets |
| Upload file ke Drive | `src/drive-storage.js` menggunakan Google Drive API |
| `Utilities.computeDigest()` | Modul `node:crypto` |
| `Utilities.formatDate()` | `Intl.DateTimeFormat` |
| `LockService` | Queue request satu proses pada `server.js`; bukan distributed lock |

## 2. Hal penting dari kode sumber asli

Saya menemukan `SPREADSHEET_ID` pada `Code.gs`, sehingga ID tersebut sekarang dipindahkan ke `.env` sebagai `SPREADSHEET_ID`.

Pada antarmuka sumber yang diunggah, pengumpulan tugas meminta siswa menempelkan **URL Google Drive**. Pencarian pada `Code.gs` tidak menemukan pemanggilan `DriveApp`, `createFile()`, atau fungsi upload Google Drive. Dengan demikian:

1. Alur yang sudah ada tetap berjalan: aplikasi menyimpan URL Drive di Google Sheets.
2. Backend Node.js juga menyediakan utilitas upload file langsung ke Drive melalui perintah terminal.
3. Utilitas upload tersebut belum dipasang pada tombol/form HTML lama. Antarmuka lama belum memiliki input file untuk upload langsung; penambahan kontrol upload di halaman perlu menjadi pekerjaan lanjutan tersendiri.

## 3. Persyaratan

- Node.js **22.16.0 atau lebih baru**.
- npm.
- Akun Google yang memiliki akses edit ke Spreadsheet lama.
- Google Cloud project untuk mengaktifkan Google Sheets API dan Google Drive API serta membuat kredensial OAuth.
- Koneksi internet.

Library `googleapis` digunakan untuk mengakses Google Sheets API dan Google Drive API dari Node.js. Dokumentasi: [Google Sheets API Node.js](https://developers.google.com/workspace/sheets/api/quickstart/nodejs) dan [Google Drive API Node.js](https://developers.google.com/workspace/drive/api/quickstart/nodejs).

## 4. Instalasi proyek

1. Ekstrak ZIP ke folder yang mudah ditemukan.
2. Buka folder `LMS-GURU-NodeJS` pada Visual Studio Code.
3. Buka Terminal di Visual Studio Code.
4. Instal dependensi:

   ```bash
   npm install
   ```

5. Salin `.env.example` menjadi `.env`.
6. Isi konfigurasi `.env` setelah membuat OAuth credential pada langkah berikutnya.

Di Windows PowerShell, salin file contoh dengan:

```powershell
Copy-Item .env.example .env
```

Jangan unggah `.env` atau `data/google-token.json` ke GitHub.

## 5. Menyiapkan Google Cloud dan OAuth

Proyek ini menggunakan OAuth 2.0 atas nama akun Google Anda. Ini membuat Node.js dapat mengakses Spreadsheet dan Drive yang memang sudah dapat diakses oleh akun tersebut. Tidak perlu memindahkan kepemilikan spreadsheet.

### A. Buat Google Cloud project

1. Buka [Google Cloud Console](https://console.cloud.google.com/).
2. Buat project baru, misalnya `Mr Sanis Class NodeJS`.
3. Pastikan project baru tersebut sedang dipilih.

### B. Aktifkan API

Pada menu **APIs & Services → Library**, aktifkan:

- Google Sheets API.
- Google Drive API.

Kedua API perlu diaktifkan di project Cloud yang sama.

### C. Atur OAuth consent screen

1. Buka menu Google Auth Platform / OAuth consent screen.
2. Untuk akun Gmail pribadi, pilih jenis pengguna **External**.
3. Isi nama aplikasi dan email kontak yang diminta.
4. Pada tahap latihan, status publikasi boleh tetap **Testing**.
5. Tambahkan akun Google yang akan digunakan sebagai **Test user**.

Catatan: aplikasi External yang masih berstatus Testing dapat memperoleh refresh token yang kedaluwarsa setelah 7 hari untuk scope selain identitas dasar. Ketika izin kedaluwarsa, lakukan otorisasi ulang melalui `/auth/google`. Batas ini berasal dari kebijakan OAuth Google. Lihat [dokumentasi masa berlaku refresh token](https://developers.google.com/identity/protocols/oauth2#expiration).

### D. Buat OAuth Client ID

1. Buka bagian **Clients** pada Google Auth Platform.
2. Pilih **Create Client**.
3. Application type: **Web application**.
4. Beri nama, misalnya `Mr Sani Node Local`.
5. Pada **Authorized redirect URIs**, masukkan persis:

   ```text
   http://localhost:3000/oauth2callback
   ```

6. Simpan.
7. Salin **Client ID** dan **Client Secret**.

### E. Isi file `.env`

Buka `.env`, lalu isi nilai berikut:

```env
GOOGLE_CLIENT_ID=Client_ID_dari_Google
GOOGLE_CLIENT_SECRET=Client_Secret_dari_Google
GOOGLE_REDIRECT_URI=http://localhost:3000/oauth2callback
SPREADSHEET_ID=ID_Spreadsheet_lama
DRIVE_FOLDER_ID=
PORT=3000
APP_TIMEZONE=Asia/Jakarta
```

Cara menemukan `SPREADSHEET_ID`: buka Google Spreadsheet, lalu salin bagian ID dari URL yang bentuknya:

```text
https://docs.google.com/spreadsheets/d/SPREADSHEET_ID/edit
```

Gunakan akun Google yang memiliki akses edit ke spreadsheet tersebut saat proses OAuth.

### F. Hubungkan akun Google

Jalankan server:

```bash
npm start
```

Buka alamat berikut pada browser:

```text
http://localhost:3000/auth/google
```

Pilih akun Google yang memiliki akses ke Spreadsheet dan izinkan aplikasi. Jika berhasil, halaman callback menampilkan pesan bahwa Google sudah terhubung.

Token disimpan lokal di `data/google-token.json`. File ini bersifat rahasia dan sudah dikecualikan dari Git melalui `.gitignore`.

## 6. Menyiapkan folder Google Drive

Aplikasi menggunakan scope `drive.file`, bukan akses penuh ke seluruh Drive. Karena itu, cara paling sederhana untuk latihan adalah membuat folder khusus melalui aplikasi.

Setelah Google berhasil terhubung, jalankan:

```bash
npm run drive:folder
```

Perintah ini akan membuat folder **Mr Sanis Class Storage** di Google Drive akun yang sudah diotorisasi dan otomatis menyimpan ID folder ke `.env`.

### Mengunggah file uji ke Drive

Misalnya ada file `contoh-materi.pdf` di folder proyek:

```bash
npm run drive:upload -- "./contoh-materi.pdf"
```

Jika berhasil, terminal menampilkan nama file dan URL Drive. File disimpan di folder aplikasi tersebut. Izin berbagi mengikuti pengaturan folder; script tidak membuat file menjadi publik secara otomatis.

Google menjelaskan bahwa Drive API mendukung upload file melalui `files.create`. Lihat [panduan upload file](https://developers.google.com/workspace/drive/api/guides/manage-uploads).

## 7. Menjalankan aplikasi

Setelah OAuth selesai:

```bash
npm start
```

Buka:

```text
http://localhost:3000
```

Untuk mengecek koneksi backend dan penyimpanan:

```text
http://localhost:3000/api/health
```

Hasil normal akan mengandung:

```json
{
  "success": true,
  "status": "running",
  "database": "Google Sheets",
  "fileStorage": "Google Drive",
  "googleConnected": true
}
```

Server akan membaca nama tab yang ada pada spreadsheet. Tab yang dibutuhkan aplikasi tetapi belum ada akan dibuat otomatis menggunakan header dari fungsi `initializeSheets()`.

## 8. Alur login dan penyimpanan data

Contoh login:

1. Siswa mengisi ID dan password di halaman HTML.
2. `public/client-api.js` menangkap pemanggilan `google.script.run.verifyLogin(...)`.
3. Proxy mengirim request `POST /api/verifyLogin` ke server Node.js.
4. `server.js` memeriksa whitelist di `src/remote-actions.js`.
5. Sebelum fungsi lama dijalankan, adapter membaca ulang tab Google Sheets ke memori melalui `refresh()`.
6. Fungsi `verifyLogin()` di `src/legacy-backend.js` membaca `Data_User` seperti pola SpreadsheetApp.
7. `src/sheet-store.js` melayani operasi `getDataRange().getValues()` dari cache yang baru dimuat dari Google Sheets.
8. Hasil fungsi dikirim kembali sebagai JSON ke browser.
9. Jika fungsi mengubah data, adapter mengirim perubahan tab terkait ke Google Sheets melalui `flush()`.

File tidak disimpan ke disk lokal sebagai database. Data siswa, materi, tugas, pengumpulan, nilai, jurnal, presensi, dan pembinaan tetap berada di Spreadsheet. File fisik yang diunggah melalui utilitas Drive disimpan di Google Drive.

## 9. File penting untuk dipelajari

| Urutan | File | Fungsi |
|---:|---|---|
| 1 | `server.js` | Membuat server HTTP, route, OAuth callback, dan alur request |
| 2 | `public/client-api.js` | Mengubah pemanggilan `google.script.run` menjadi `fetch()` |
| 3 | `src/remote-actions.js` | Daftar fungsi backend yang boleh diakses browser |
| 4 | `src/google-auth.js` | Login OAuth Google dan pembuatan API client |
| 5 | `src/gas-compat.js` | Menggantikan objek `SpreadsheetApp`, `Utilities`, dan `LockService` |
| 6 | `src/sheet-store.js` | Membaca/menulis Google Sheets melalui API |
| 7 | `src/drive-storage.js` | Membuat folder dan upload file ke Google Drive |
| 8 | `src/legacy-backend.js` | Logika login, tugas, nilai, presensi, pembinaan, dan ekspor |

## 10. Batasan dan catatan keamanan

1. Versi ini adalah bahan latihan lokal, belum siap dipublikasikan untuk pengguna sungguhan.
2. Adapter membaca dan menulis satu snapshot tab yang berubah. Hindari mengubah tab data secara manual tepat ketika aplikasi sedang menyimpan perubahan.
3. Queue hanya mengatur request dalam satu proses Node.js. Ini bukan lock terdistribusi untuk banyak instance.
4. Jangan menaruh formula penting pada tab data yang dikelola aplikasi. Baris data yang diubah dikirim ulang sebagai nilai.
5. Password tetap mengikuti algoritma hash dari kode sumber lama. Sebelum produksi, autentikasi perlu direfaktor menggunakan Argon2id atau bcrypt, serta validasi dan pembatasan percobaan login.
6. Token OAuth dan file `.env` tidak boleh dibagikan atau di-commit.
7. Pada akun Google yang memakai OAuth app External berstatus Testing, otorisasi dapat kedaluwarsa setelah 7 hari. Untuk publikasi, proses konfigurasi dan verifikasi OAuth harus dituntaskan.
8. Deployment Vercel tidak boleh memakai penyimpanan token lokal yang diasumsikan persisten. Perlu pengelolaan token dan cache yang aman untuk lingkungan serverless, serta desain penulisan Sheets yang tahan terhadap banyak instance.

## 11. Urutan latihan yang disarankan

1. Jalankan `npm start` dan buka `/api/health`.
2. Pelajari `/auth/google` sampai Anda paham redirect dan callback OAuth.
3. Buka `server.js`, ikuti satu request `verifyLogin` dari browser sampai server.
4. Buka `src/sheet-store.js`, pelajari bagaimana `getDataRange()` mengambil data dari cache dan bagaimana `flush()` menulis kembali ke Sheets.
5. Jalankan `npm run drive:folder` dan `npm run drive:upload -- "./file.pdf"` untuk melihat alur Drive API.
6. Setelah itu, pelajari `legacy-backend.js` satu fungsi pada satu waktu.

Jangan langsung mengubah banyak fungsi bisnis sekaligus. Mulailah dari alur login, kemudian dashboard, baru tugas dan nilai.


## Deployment online (Vercel)

Ikuti panduan [`DEPLOY-VERCEL.md`](./DEPLOY-VERCEL.md). Backend menggunakan Vercel Functions, sedangkan file frontend di `public/` dilayani sebagai aset statis. Source mendukung `GOOGLE_TOKEN_JSON` sebagai environment variable rahasia karena filesystem function Vercel tidak persisten. Jangan pernah menaruh nilai token tersebut ke GitHub.



## Deployment ke Vercel

Versi ini menyediakan adapter serverless di `api/[action].js` dan konfigurasi `vercel.json`. Ikuti panduan [DEPLOY-VERCEL.md](./DEPLOY-VERCEL.md). Token Google produksi dibaca dari environment variable `GOOGLE_TOKEN_JSON`; jangan mengunggah `.env` atau `data/google-token.json` ke GitHub.

=======
"# Mr.Sani" 
"# Mr.Sani" 
=======
>>>>>>> origin/main# Mr.Sani-sClass
Learning Management System for monitoring student progress
>>>>>>> d2cddc0036d36f6387b84c0c28fdd12fdd8526e6

