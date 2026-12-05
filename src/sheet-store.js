'use strict';

/**
 * Adapter sinkron bergaya SpreadsheetApp di atas Google Sheets API.
 *
 * Backend GAS lama membaca/menulis secara sinkron. Google API bersifat async,
 * sehingga server melakukan pola berikut pada tiap request:
 *   1. refresh(): ambil snapshot tab Google Sheets ke memori Node.js.
 *   2. jalankan fungsi backend lama secara sinkron.
 *   3. flush(): kirim tab yang berubah kembali ke Google Sheets.
 *
 * Request API diserialkan oleh server.js agar dua request dalam satu proses
 * tidak menimpa cache satu sama lain. Untuk deployment multi-instance, pola
 * snapshot ini perlu diganti dengan operasi API granular/locking terdistribusi.
 */

const SHEET_RANGE_END = 'ZZ';
const DAY_MS = 24 * 60 * 60 * 1000;
const SHEETS_EPOCH_UTC = Date.UTC(1899, 11, 30);
const APP_TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Jakarta';

const DATE_COLUMNS = {
  Tugas: { 4: 'DATE' },
  Pengumpulan_Nilai: { 0: 'DATE_TIME' },
  Jurnal_Mengajar: { 1: 'DATE' },
  Rekap_Ketidakhadiran: { 1: 'DATE' },
  Pembinaan_Siswa: { 4: 'DATE', 7: 'DATE_TIME' }
};

function datePartsInZone(date, timeZone = APP_TIMEZONE) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  return Object.fromEntries(parts.map(part => [part.type, part.value]));
}

function serialToDate(serial, timeZone = APP_TIMEZONE) {
  const wallClockUtc = SHEETS_EPOCH_UTC + Number(serial) * DAY_MS;
  // Google Sheets serial merepresentasikan jam dinding pada zona waktu sheet.
  // Mencari offset zona waktu pada tanggal tersebut agar Date yang dihasilkan
  // akan diformat kembali dengan hari/jam yang sama oleh Intl.
  const probe = new Date(wallClockUtc);
  const parts = datePartsInZone(probe, timeZone);
  const representedUtc = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour), Number(parts.minute), Number(parts.second)
  );
  const offset = representedUtc - wallClockUtc;
  return new Date(wallClockUtc - offset);
}

function dateToSerial(date, timeZone = APP_TIMEZONE) {
  const parts = datePartsInZone(date, timeZone);
  const wallClockUtc = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour), Number(parts.minute), Number(parts.second)
  );
  return (wallClockUtc - SHEETS_EPOCH_UTC) / DAY_MS;
}

function quoteSheetName(name) {
  return `'${String(name).replace(/'/g, "''")}'`;
}

function normalizeReadValue(sheetName, columnIndex, value) {
  if (value === null || value === undefined) return '';
  const dateType = DATE_COLUMNS[sheetName]?.[columnIndex];
  if (dateType && typeof value === 'number' && Number.isFinite(value)) {
    return serialToDate(value);
  }
  return value;
}

function normalizeWriteValue(sheetName, columnIndex, value) {
  if (value === null || value === undefined) return '';
  // Object.prototype.toString juga mengenali Date yang dibuat di vm context lain.
  if (value instanceof Date || Object.prototype.toString.call(value) === '[object Date]') return dateToSerial(value);
  if (typeof value === 'number' && !Number.isFinite(value)) return '';
  return value;
}

class SheetRange {
  constructor(sheet, row, column, numRows = 1, numColumns = 1) {
    this.sheet = sheet;
    this.row = row;
    this.column = column;
    this.numRows = numRows;
    this.numColumns = numColumns;
  }

  getValues() {
    const rows = this.sheet._readRows();
    const output = [];
    for (let r = 0; r < this.numRows; r += 1) {
      const sourceRow = rows[this.row - 1 + r] || [];
      const resultRow = [];
      for (let c = 0; c < this.numColumns; c += 1) {
        resultRow.push(sourceRow[this.column - 1 + c] ?? '');
      }
      output.push(resultRow);
    }
    return output;
  }

  getValue() {
    return this.getValues()[0]?.[0] ?? '';
  }

  setValues(values) {
    if (!Array.isArray(values) || values.length !== this.numRows) {
      throw new Error('Jumlah baris setValues tidak sesuai dengan ukuran range.');
    }
    const rows = this.sheet._readRows();
    while (rows.length < this.row - 1 + this.numRows) rows.push([]);

    for (let r = 0; r < this.numRows; r += 1) {
      const source = values[r];
      if (!Array.isArray(source) || source.length !== this.numColumns) {
        throw new Error('Jumlah kolom setValues tidak sesuai dengan ukuran range.');
      }
      const targetRow = rows[this.row - 1 + r];
      while (targetRow.length < this.column - 1 + this.numColumns) targetRow.push('');
      for (let c = 0; c < this.numColumns; c += 1) {
        targetRow[this.column - 1 + c] = source[c] ?? '';
      }
    }
    this.sheet._saveRows(rows);
    return this;
  }

  setValue(value) {
    return this.setValues([[value]]);
  }

  clearContent() {
    const rows = this.sheet._readRows();
    for (let r = 0; r < this.numRows; r += 1) {
      const rowIndex = this.row - 1 + r;
      if (!rows[rowIndex]) continue;
      for (let c = 0; c < this.numColumns; c += 1) {
        const columnIndex = this.column - 1 + c;
        if (columnIndex < rows[rowIndex].length) rows[rowIndex][columnIndex] = '';
      }
    }
    this.sheet._saveRows(rows);
    return this;
  }
}

class GoogleSheetsStore {
  constructor(sheetsApi, spreadsheetId) {
    if (!sheetsApi) throw new Error('Google Sheets API client belum dibuat.');
    if (!spreadsheetId) throw new Error('SPREADSHEET_ID belum diisi di file .env.');
    this.api = sheetsApi;
    this.spreadsheetId = spreadsheetId;
    this.rowsByName = new Map();
    this.sheetNames = new Set();
    this.dirtySheets = new Set();
    this.newSheets = new Set();
    this.rowCounts = new Map();
    this.loaded = false;
  }

  async refresh() {
    if (this.dirtySheets.size || this.newSheets.size) {
      throw new Error('Ada perubahan Google Sheets yang belum dikirim. Jalankan flush() sebelum refresh().');
    }

    const meta = await this.api.spreadsheets.get({
      spreadsheetId: this.spreadsheetId,
      fields: 'properties(timeZone),sheets.properties(title,sheetId)'
    });
    const sheets = meta.data.sheets || [];
    const names = sheets.map(item => item.properties.title);
    this.sheetNames = new Set(names);
    this.rowsByName.clear();
    this.rowCounts.clear();

    if (names.length) {
      const ranges = names.map(name => `${quoteSheetName(name)}!A:${SHEET_RANGE_END}`);
      const response = await this.api.spreadsheets.values.batchGet({
        spreadsheetId: this.spreadsheetId,
        ranges,
        valueRenderOption: 'UNFORMATTED_VALUE',
        dateTimeRenderOption: 'SERIAL_NUMBER'
      });
      const valueRanges = response.data.valueRanges || [];
      names.forEach((name, index) => {
        const sourceRows = valueRanges[index]?.values || [];
        const converted = sourceRows.map(row => row.map((value, columnIndex) => (
          normalizeReadValue(name, columnIndex, value)
        )));
        this.rowsByName.set(name, converted);
        this.rowCounts.set(name, converted.length);
      });
    }

    this.loaded = true;
    return this;
  }

  getSheetByName(name) {
    const cleanName = String(name);
    return this.sheetNames.has(cleanName) ? new Sheet(this, cleanName) : null;
  }

  insertSheet(name) {
    const cleanName = String(name).trim();
    if (!cleanName) throw new Error('Nama sheet tidak boleh kosong.');
    if (this.sheetNames.has(cleanName)) throw new Error(`Sheet "${cleanName}" sudah ada.`);
    this.sheetNames.add(cleanName);
    this.rowsByName.set(cleanName, []);
    this.newSheets.add(cleanName);
    this.dirtySheets.add(cleanName);
    return new Sheet(this, cleanName);
  }

  listSheets() {
    return [...this.sheetNames].sort().map(name => ({ name }));
  }

  async discardPendingChanges() {
    // Jika flush gagal, buang snapshot yang belum pasti tersimpan lalu baca ulang
    // kondisi aktual Google Sheets agar server tidak terjebak pada cache dirty.
    this.dirtySheets.clear();
    this.newSheets.clear();
    return this.refresh();
  }

  async flush() {
    if (!this.loaded) throw new Error('Google Sheets belum dimuat. Jalankan refresh() terlebih dahulu.');
    if (!this.dirtySheets.size && !this.newSheets.size) return;

    const newNames = [...this.newSheets];
    const newSheetIds = new Map();

    if (newNames.length) {
      const addResponse = await this.api.spreadsheets.batchUpdate({
        spreadsheetId: this.spreadsheetId,
        requestBody: {
          requests: newNames.map(title => ({ addSheet: { properties: { title } } }))
        }
      });
      (addResponse.data.replies || []).forEach((reply, index) => {
        const sheetId = reply.addSheet?.properties?.sheetId;
        if (sheetId !== undefined) newSheetIds.set(newNames[index], sheetId);
      });
    }

    for (const name of this.dirtySheets) {
      const quotedName = quoteSheetName(name);
      const rows = this.rowsByName.get(name) || [];
      const previousRowCount = this.rowCounts.get(name) || 0;

      // Tulis isi baru terlebih dahulu. Jangan mengosongkan tab sebelum update,
      // karena kegagalan jaringan setelah clear dapat menghilangkan data lama.
      if (rows.length) {
        const values = rows.map(row => row.map((value, columnIndex) => (
          normalizeWriteValue(name, columnIndex, value)
        )));
        await this.api.spreadsheets.values.update({
          spreadsheetId: this.spreadsheetId,
          range: `${quotedName}!A1`,
          valueInputOption: 'RAW',
          requestBody: { values }
        });
      }

      // Bersihkan sisa baris lama hanya jika jumlah baris berkurang.
      if (previousRowCount > rows.length) {
        const firstStaleRow = rows.length + 1;
        await this.api.spreadsheets.values.clear({
          spreadsheetId: this.spreadsheetId,
          range: `${quotedName}!A${firstStaleRow}:${SHEET_RANGE_END}${previousRowCount}`
        });
      }
      this.rowCounts.set(name, rows.length);
    }

    // Beri format tanggal pada kolom tanggal tab yang baru dibuat.
    const formatRequests = [];
    for (const [name, sheetId] of newSheetIds.entries()) {
      for (const [columnIndex, formatType] of Object.entries(DATE_COLUMNS[name] || {})) {
        formatRequests.push({
          repeatCell: {
            range: {
              sheetId,
              startRowIndex: 1,
              startColumnIndex: Number(columnIndex),
              endColumnIndex: Number(columnIndex) + 1
            },
            cell: {
              userEnteredFormat: {
                numberFormat: {
                  type: formatType === 'DATE_TIME' ? 'DATE_TIME' : 'DATE',
                  pattern: formatType === 'DATE_TIME' ? 'dd/MM/yyyy HH:mm' : 'dd/MM/yyyy'
                }
              }
            },
            fields: 'userEnteredFormat.numberFormat'
          }
        });
      }
    }
    if (formatRequests.length) {
      await this.api.spreadsheets.batchUpdate({
        spreadsheetId: this.spreadsheetId,
        requestBody: { requests: formatRequests }
      });
    }

    this.dirtySheets.clear();
    this.newSheets.clear();
  }
}

class Sheet {
  constructor(store, name) {
    this.store = store;
    this.name = name;
  }

  _readRows() {
    if (!this.store.rowsByName.has(this.name)) {
      throw new Error(`Sheet "${this.name}" tidak ditemukan.`);
    }
    return this.store.rowsByName.get(this.name);
  }

  _saveRows(rows) {
    this.store.rowsByName.set(this.name, rows);
    this.store.dirtySheets.add(this.name);
  }

  getDataRange() {
    const rows = this._readRows();
    const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
    return new SheetRange(this, 1, 1, Math.max(rows.length, 1), Math.max(columns, 1));
  }

  getRange(row, column, numRows = 1, numColumns = 1) {
    for (const [label, value] of Object.entries({ row, column, numRows, numColumns })) {
      if (!Number.isInteger(value) || value < 1) {
        throw new Error(`Parameter ${label} harus berupa bilangan bulat positif.`);
      }
    }
    return new SheetRange(this, row, column, numRows, numColumns);
  }

  appendRow(values) {
    if (!Array.isArray(values)) throw new Error('appendRow membutuhkan array.');
    const rows = this._readRows();
    rows.push([...values]);
    this._saveRows(rows);
    return this;
  }

  getLastRow() {
    const rows = this._readRows();
    for (let index = rows.length - 1; index >= 0; index -= 1) {
      if (rows[index].some(value => value !== '' && value !== null && value !== undefined)) return index + 1;
    }
    return 0;
  }

  getLastColumn() {
    return this._readRows().reduce((max, row) => Math.max(max, row.length), 0);
  }

  deleteRow(rowNumber) {
    const rows = this._readRows();
    if (!Number.isInteger(rowNumber) || rowNumber < 1 || rowNumber > rows.length) {
      throw new Error('Nomor baris yang akan dihapus tidak valid.');
    }
    rows.splice(rowNumber - 1, 1);
    this._saveRows(rows);
    return this;
  }
}

module.exports = { GoogleSheetsStore, SheetRange, serialToDate, dateToSerial };
