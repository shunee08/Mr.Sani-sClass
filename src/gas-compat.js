'use strict';

const crypto = require('node:crypto');
const { GoogleSheetsStore } = require('./sheet-store');

function formatWithTimezone(input, timeZone, pattern) {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return String(input ?? '');
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timeZone || 'Asia/Jakarta',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const replacements = {
    yyyy: values.year,
    MM: values.month,
    dd: values.day,
    HH: values.hour,
    mm: values.minute,
    ss: values.second
  };
  return String(pattern || 'dd/MM/yyyy').replace(/yyyy|MM|dd|HH|mm|ss/g, token => replacements[token]);
}

function createGasCompat(sheetsApi, spreadsheetId) {
  const store = new GoogleSheetsStore(sheetsApi, spreadsheetId);

  // getActiveSpreadsheet() diarahkan ke spreadsheet yang ID-nya berasal dari .env.
  const SpreadsheetApp = {
    openById() { return store; },
    getActiveSpreadsheet() { return store; }
  };

  const Utilities = {
    DigestAlgorithm: { SHA_256: 'SHA-256' },
    Charset: { UTF_8: 'utf8' },
    computeDigest(algorithm, value, charset) {
      if (algorithm !== 'SHA-256') throw new Error(`Algoritma digest belum didukung: ${algorithm}`);
      const digest = crypto.createHash('sha256').update(String(value), charset || 'utf8').digest();
      return Array.from(digest, byte => byte > 127 ? byte - 256 : byte);
    },
    formatDate: formatWithTimezone,
    getUuid: () => crypto.randomUUID()
  };

  // Mutasi request diserialkan pada server.js. Lock ini menjaga pola pemanggilan
  // backend lama tetapi bukan distributed lock untuk beberapa server instance.
  const LockService = {
    getScriptLock() {
      return {
        waitLock() {},
        releaseLock() {}
      };
    }
  };

  return { SpreadsheetApp, Utilities, LockService, store };
}

module.exports = { createGasCompat };
