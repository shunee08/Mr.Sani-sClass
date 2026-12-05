'use strict';

require('dotenv').config();

const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { URL } = require('node:url');
const { createGoogleAuth } = require('./src/google-auth');
const { createGasCompat } = require('./src/gas-compat');
const { createDriveStorage } = require('./src/drive-storage');
const allowedActions = require('./src/remote-actions');

const PORT = Number(process.env.PORT || 3000);
const SPREADSHEET_ID = process.env.SPREADSHEET_ID || '';
const BACKEND_PATH = path.join(__dirname, 'src', 'legacy-backend.js');
const PUBLIC_PATH = path.join(__dirname, 'public');
const MAX_BODY_SIZE = 1024 * 1024;

const googleAuth = createGoogleAuth();
let compat = null;
let context = null;
let googleReady = false;
let driveStorage = null;
let apiQueue = Promise.resolve();
let pendingOAuthState = null;

function createBackendContext(storeCompat) {
  const backendSource = fs.readFileSync(BACKEND_PATH, 'utf8');
  const contextObject = {
    SpreadsheetApp: storeCompat.SpreadsheetApp,
    Utilities: storeCompat.Utilities,
    LockService: storeCompat.LockService,
    console,
    setTimeout,
    clearTimeout
  };
  const sandbox = vm.createContext(contextObject);

  const apiNames = [...allowedActions];
  const exportCode = `\n;globalThis.__remoteApi = { ${apiNames.map(name => `${name}: ${name}`).join(', ')} };\nglobalThis.__initializeSheets = initializeSheets;\n`;
  vm.runInContext(backendSource + exportCode, sandbox, {
    filename: 'legacy-backend.js',
    timeout: 5000
  });
  return sandbox;
}

async function initializeGoogleBackends() {
  if (!googleAuth.hasTokens()) {
    googleReady = false;
    return false;
  }
  if (!SPREADSHEET_ID) {
    throw new Error('SPREADSHEET_ID belum diisi pada file .env.');
  }

  const sheetsApi = googleAuth.getSheetsClient();
  compat = createGasCompat(sheetsApi, SPREADSHEET_ID);
  context = createBackendContext(compat);

  await compat.store.refresh();
  context.__initializeSheets();
  await compat.store.flush();

  driveStorage = createDriveStorage(googleAuth.getDriveClient(), process.env.DRIVE_FOLDER_ID || '');
  googleReady = true;
  return true;
}

let googleInitPromise = null;

/**
 * Memastikan token dan koneksi Google siap pada setiap cold start Vercel.
 * Memori function tidak dijadikan penyimpanan permanen; token dibaca dari
 * GOOGLE_TOKEN_JSON pada environment variable Vercel.
 */
async function ensureGoogleBackends() {
  if (googleReady && context && compat) return true;
  if (googleInitPromise) return googleInitPromise;

  googleInitPromise = (async () => {
    await googleAuth.loadSavedTokens();
    if (!googleAuth.hasTokens()) {
      googleReady = false;
      return false;
    }
    await initializeGoogleBackends();
    return googleReady;
  })();

  try {
    return await googleInitPromise;
  } finally {
    googleInitPromise = null;
  }
}

function sendJson(response, statusCode, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(body);
}

function sendHtml(response, statusCode, html) {
  response.writeHead(statusCode, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(html);
}

function readJsonBody(request) {
  // Vercel dapat menyediakan body yang sudah diparse sebelum handler dipanggil.
  if (request.body && typeof request.body === 'object' && !Buffer.isBuffer(request.body)) {
    return Promise.resolve(request.body);
  }
  if (typeof request.body === 'string' && request.body.trim()) {
    try { return Promise.resolve(JSON.parse(request.body)); }
    catch (_error) { return Promise.reject(new Error('Body request harus berupa JSON yang valid.')); }
  }
  return new Promise((resolve, reject) => {
    let rawBody = '';
    request.setEncoding('utf8');
    request.on('data', chunk => {
      rawBody += chunk;
      if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_SIZE) {
        reject(new Error('Ukuran request melebihi batas 1 MB.'));
        request.destroy();
      }
    });
    request.on('end', () => {
      if (!rawBody.trim()) return resolve({});
      try {
        resolve(JSON.parse(rawBody));
      } catch (_error) {
        reject(new Error('Body request harus berupa JSON yang valid.'));
      }
    });
    request.on('error', reject);
  });
}

function getContentType(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.ico': 'image/x-icon'
  };
  return types[extension] || 'application/octet-stream';
}

function serveStaticFile(request, response, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    sendJson(response, 405, { success: false, error: 'Method tidak diizinkan.' });
    return;
  }
  const relativePath = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const filePath = path.resolve(PUBLIC_PATH, relativePath);
  const publicRoot = path.resolve(PUBLIC_PATH) + path.sep;
  if (!filePath.startsWith(publicRoot) && filePath !== path.resolve(PUBLIC_PATH, 'index.html')) {
    sendJson(response, 403, { success: false, error: 'Akses file ditolak.' });
    return;
  }
  fs.readFile(filePath, (error, content) => {
    if (error) {
      sendJson(response, error.code === 'ENOENT' ? 404 : 500, {
        success: false,
        error: error.code === 'ENOENT' ? 'Halaman atau file tidak ditemukan.' : 'File gagal dibaca.'
      });
      return;
    }
    response.writeHead(200, {
      'Content-Type': getContentType(filePath),
      'Content-Length': content.length,
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(request.method === 'HEAD' ? undefined : content);
  });
}

function enqueueApiJob(job) {
  const current = apiQueue.then(job, job);
  apiQueue = current.catch(() => undefined);
  return current;
}

async function handleRequest(request, response) {
  const requestUrl = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(requestUrl.pathname);

  if (request.method === 'GET' && pathname === '/auth/google') {
    try {
      if (!googleAuth.configured) throw new Error('Isi GOOGLE_CLIENT_ID dan GOOGLE_CLIENT_SECRET di file .env terlebih dahulu.');
      pendingOAuthState = crypto.randomBytes(24).toString('hex');
      response.writeHead(302, { Location: googleAuth.getAuthorizationUrl(pendingOAuthState), 'Cache-Control': 'no-store' });
      response.end();
    } catch (error) {
      sendHtml(response, 500, `<h2>Konfigurasi Google belum siap</h2><p>${escapeHtml(error.message)}</p>`);
    }
    return;
  }

  if (request.method === 'GET' && pathname === '/oauth2callback') {
    const code = requestUrl.searchParams.get('code');
    const oauthError = requestUrl.searchParams.get('error');
    if (oauthError) {
      sendHtml(response, 400, `<h2>Google OAuth gagal</h2><p>${escapeHtml(oauthError)}</p>`);
      return;
    }
    if (!code) {
      sendHtml(response, 400, '<h2>Kode otorisasi tidak ditemukan.</h2>');
      return;
    }
    const returnedState = requestUrl.searchParams.get('state');
    if (!pendingOAuthState || returnedState !== pendingOAuthState) {
      sendHtml(response, 400, '<h2>State OAuth tidak cocok. Ulangi proses koneksi Google.</h2>');
      return;
    }
    pendingOAuthState = null;
    try {
      await googleAuth.exchangeCode(code);
      await initializeGoogleBackends();
      sendHtml(response, 200, '<h2>Google berhasil terhubung.</h2><p>Google Sheets dan Drive siap digunakan. Kembali ke <a href="/">aplikasi</a>.</p>');
    } catch (error) {
      console.error('[OAuth callback]', error);
      sendHtml(response, 500, `<h2>Koneksi Google belum berhasil</h2><p>${escapeHtml(error.message)}</p><p>Periksa kembali ID spreadsheet, izin akun, dan konfigurasi API.</p>`);
    }
    return;
  }

  if (request.method === 'GET' && pathname === '/api/health') {
    sendJson(response, 200, {
      success: true,
      status: 'running',
      database: 'Google Sheets',
      fileStorage: 'Google Drive',
      googleConnected: googleReady
    });
    return;
  }

  if (request.method === 'POST' && pathname.startsWith('/api/')) {
    const action = pathname.slice('/api/'.length);
    if (!allowedActions.has(action)) {
      sendJson(response, 404, { success: false, error: 'Aksi API tidak dikenal.' });
      return;
    }
    if (!context || typeof context.__remoteApi[action] !== 'function' || !googleReady || !compat) {
      sendJson(response, 503, {
        success: false,
        error: 'Google belum terhubung. Pastikan environment variable GOOGLE_TOKEN_JSON sudah diisi dengan token Google yang valid.'
      });
      return;
    }

    try {
      const body = await readJsonBody(request);
      const args = body && Array.isArray(body.args) ? body.args : [];
      const result = await enqueueApiJob(async () => {
        await compat.store.refresh();
        try {
          const actionResult = context.__remoteApi[action](...args);
          await compat.store.flush();
          return actionResult;
        } catch (error) {
          try {
            await compat.store.discardPendingChanges();
          } catch (recoveryError) {
            console.error('[Sheets recovery]', recoveryError.message);
          }
          throw error;
        }
      });
      sendJson(response, 200, { success: true, data: result ?? null });
    } catch (error) {
      console.error(`[API ${action}]`, error);
      if (!response.headersSent && !response.destroyed) {
        sendJson(response, 500, {
          success: false,
          error: error && error.message ? error.message : 'Terjadi kesalahan pada server.'
        });
      }
    }
    return;
  }

  serveStaticFile(request, response, pathname);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

async function start() {
  if (googleAuth.configured) {
    try {
      const ready = await ensureGoogleBackends();
      if (ready) console.log('Google Sheets terhubung.');
      else console.log('Google belum diotorisasi. Buka http://localhost:3000/auth/google setelah server aktif.');
    } catch (error) {
      googleReady = false;
      console.error('[Google startup]', error.message);
      console.log('Server tetap berjalan agar konfigurasi OAuth dapat diperbaiki.');
    }
  } else {
    console.log('Isi GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, dan SPREADSHEET_ID di file .env.');
  }

  const server = http.createServer(handleRequest);
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`\nMr. Sani's Class berjalan di http://localhost:${PORT}`);
    console.log(`Database: Google Sheets${googleReady ? ' (terhubung)' : ' (belum terhubung)'}`);
    console.log('File storage: Google Drive (melalui akun Google yang diotorisasi)');
    console.log('Tekan Ctrl + C untuk menghentikan server.\n');
  });

  function shutdown() {
    server.close(() => process.exit(0));
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

if (require.main === module) {
  start().catch(error => {
    console.error('Server gagal dimulai:', error);
    process.exitCode = 1;
  });
} else {
  module.exports = { handleRequest, ensureGoogleBackends };
}
