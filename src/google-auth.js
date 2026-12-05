'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { google } = require('googleapis');

const SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  // Lebih terbatas daripada akses penuh Drive. Aplikasi mengelola file/folder
  // yang dibuat atau dibuka melalui aplikasi ini.
  'https://www.googleapis.com/auth/drive.file'
];

function createGoogleAuth() {
  const clientId = process.env.GOOGLE_CLIENT_ID || '';
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET || '';
  const redirectUri = process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3000/oauth2callback';
  const tokenPath = path.resolve(
    process.env.GOOGLE_TOKEN_PATH || path.join(__dirname, '..', 'data', 'google-token.json')
  );

  const configured = Boolean(clientId && clientSecret);
  const oauth2Client = configured
    ? new google.auth.OAuth2(clientId, clientSecret, redirectUri)
    : null;

  let currentTokens = null;
  let tokenWriteQueue = Promise.resolve();

  async function persistTokens() {
    if (!currentTokens) return;
    // Vercel Functions memakai filesystem read-only; token produksi dibaca dari
    // GOOGLE_TOKEN_JSON (environment variable terenkripsi), bukan ditulis ke disk.
    if (process.env.VERCEL === '1' || process.env.VERCEL === 'true') return;
    tokenWriteQueue = tokenWriteQueue.then(async () => {
      await fs.mkdir(path.dirname(tokenPath), { recursive: true });
      const tempPath = `${tokenPath}.tmp`;
      await fs.writeFile(tempPath, JSON.stringify(currentTokens, null, 2), { mode: 0o600 });
      await fs.rename(tempPath, tokenPath);
    });
    await tokenWriteQueue;
  }

  if (oauth2Client) {
    oauth2Client.on('tokens', tokens => {
      const previousRefreshToken = currentTokens && currentTokens.refresh_token;
      currentTokens = { ...(currentTokens || {}), ...tokens };
      if (
        process.env.GOOGLE_TOKEN_JSON &&
        tokens.refresh_token &&
        previousRefreshToken &&
        tokens.refresh_token !== previousRefreshToken
      ) {
        console.warn('[Google Auth] Google menerbitkan refresh token baru. Perbarui secret GOOGLE_TOKEN_JSON pada dashboard hosting.');
      }
      persistTokens().catch(error => {
        console.error('[Google Auth] Gagal menyimpan token terbaru:', error.message);
      });
    });
  }

  async function loadSavedTokens() {
    if (!oauth2Client) return false;

    // Hosting serverless/free sering memiliki filesystem sementara.
    // Pada deployment, token dapat diberikan sebagai secret environment variable.
    const tokenJsonFromEnv = process.env.GOOGLE_TOKEN_JSON || '';
    if (tokenJsonFromEnv.trim()) {
      try {
        currentTokens = JSON.parse(tokenJsonFromEnv);
      } catch (_error) {
        throw new Error('GOOGLE_TOKEN_JSON bukan JSON yang valid. Salin isi data/google-token.json secara utuh ke environment variable tersebut.');
      }
      if (!currentTokens || typeof currentTokens !== 'object' || Array.isArray(currentTokens)) {
        throw new Error('GOOGLE_TOKEN_JSON harus berisi objek token OAuth Google.');
      }
      oauth2Client.setCredentials(currentTokens);
      return Boolean(currentTokens.refresh_token || currentTokens.access_token);
    }

    // Untuk penggunaan lokal atau hosting dengan persistent disk.
    try {
      currentTokens = JSON.parse(await fs.readFile(tokenPath, 'utf8'));
      oauth2Client.setCredentials(currentTokens);
      return Boolean(currentTokens.refresh_token || currentTokens.access_token);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw new Error(`File token Google tidak dapat dibaca: ${error.message}`);
      }
      return false;
    }
  }

  function getAuthorizationUrl(state) {
    if (!oauth2Client) {
      throw new Error('Isi GOOGLE_CLIENT_ID dan GOOGLE_CLIENT_SECRET di file .env terlebih dahulu.');
    }
    return oauth2Client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: true,
      scope: SCOPES,
      state
    });
  }

  async function exchangeCode(code) {
    if (!oauth2Client) throw new Error('Konfigurasi OAuth Google belum lengkap.');
    const { tokens } = await oauth2Client.getToken(code);
    currentTokens = { ...(currentTokens || {}), ...tokens };
    oauth2Client.setCredentials(currentTokens);
    await persistTokens();
    return currentTokens;
  }

  function getSheetsClient() {
    if (!oauth2Client || !currentTokens) {
      throw new Error('Google belum terhubung. Buka http://localhost:3000/auth/google terlebih dahulu.');
    }
    return google.sheets({ version: 'v4', auth: oauth2Client });
  }

  function getDriveClient() {
    if (!oauth2Client || !currentTokens) {
      throw new Error('Google belum terhubung. Buka http://localhost:3000/auth/google terlebih dahulu.');
    }
    return google.drive({ version: 'v3', auth: oauth2Client });
  }

  return {
    configured,
    redirectUri,
    tokenPath,
    loadSavedTokens,
    getAuthorizationUrl,
    exchangeCode,
    getSheetsClient,
    getDriveClient,
    hasTokens: () => Boolean(currentTokens && (currentTokens.refresh_token || currentTokens.access_token)),
    scopes: SCOPES
  };
}

module.exports = { createGoogleAuth };
