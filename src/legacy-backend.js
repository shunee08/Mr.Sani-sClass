/*******************************************************
 * MR. SANI'S CLASS
 * Google Apps Script Backend
 *******************************************************/
// ======================================================
// KONFIGURASI
// ======================================================

const SPREADSHEET_ID = ''; // ID spreadsheet diambil oleh adapter Node.js dari .env.

const SPREADSHEET_NAME = 'Bahan Ngajar';

const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

const APP_TIMEZONE = 'Asia/Jakarta';

// ------------------------------------------------------
// BOBOT NILAI AKHIR
// ------------------------------------------------------
// Bobot kategori tugas adalah bobot akhir dalam skala 100.
// Total kategori tugas = 95%; bonus kehadiran = 5%.
// Jika kategori tidak digunakan / belum memiliki nilai yang layak dihitung,
// bobot kategori aktif dinormalisasi secara proporsional agar tetap berjumlah 95%.
// ------------------------------------------------------

const SCORE_WEIGHT = 0.95;
const ATTENDANCE_WEIGHT = 0.05;
const TASK_CATEGORY_WEIGHTS = {
  'Exercise': 0.10,
  'Daily Assessment': 0.20,
  'Practice': 0.25,
  'Quiz': 0.05,
  'Mid-Term Assessment': 0.15,
  'Final Assessment': 0.20
};

// ======================================================
// SPREADSHEET HELPERS
// ======================================================

function getSS() {
  if (SPREADSHEET_ID && SPREADSHEET_ID.trim() !== '') {
    return SpreadsheetApp.openById(SPREADSHEET_ID.trim());
  }

  // Fallback menggunakan active spreadsheet.
  const active = SpreadsheetApp.getActiveSpreadsheet();
  if (!active) {
    throw new Error('Spreadsheet tidak ditemukan. Periksa SPREADSHEET_ID pada file .env dan izin akun Google.');
  }
  return active;
}

function getSheet(name) {
  const sheet = getSS().getSheetByName(name);
  if (!sheet) {
    throw new Error('Sheet "' + name + '" tidak ditemukan.');
  }
  return sheet;
}

function clean(value) {
  if (value === null || value === undefined) {
    return '';
  }
  return String(value).trim();
}

// ======================================================
// DATE HELPERS
// ======================================================

function formatDate(value, pattern) {
  pattern = pattern || 'dd/MM/yyyy';
  if (value === null || value === undefined || value === '') {
    return '';
  }
  let date;
  if (value instanceof Date) {
    date = value;
  } else {
    date = new Date(value);
  }
  if (isNaN(date.getTime())) {
    return clean(value);
  }
  return Utilities.formatDate(date, APP_TIMEZONE, pattern);
}

function parseInputDate(dateString) {
  if (!dateString) {
    return null;
  }
  const parts = dateString.split('-');
  if (parts.length !== 3) {
    return null;
  }
  const year = Number(parts[0]);
  const month = Number(parts[1]) - 1;
  const day = Number(parts[2]);
  const date = new Date(year, month, day);
  if (isNaN(date.getTime())) {
    return null;
  }
  return date;
}

// ======================================================
// URL
// ======================================================

function isValidUrl(url) {
  const value = clean(url);

  // Link pengumpulan harus berupa URL HTTP/HTTPS lengkap.
  // Regex digunakan agar validasi tidak bergantung pada objek URL
  // yang belum tentu tersedia di seluruh runtime Apps Script.
  return /^https?:\/\/(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d{1,5})?(?:[/?#][^\s]*)?$/i.test(value);
}

// ======================================================
// PASSWORD / HASH
// ======================================================

function sha256(value) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, value, Utilities.Charset.UTF_8);

  return digest
    .map(function(byte) {
      const v = (byte < 0 ? byte + 256 : byte).toString(16);
      return v.length === 1 ? '0' + v : v;
    })
    .join('');
}

function passwordMatches(inputPassword, storedPassword) {
  const input = clean(inputPassword);
  const stored = clean(storedPassword);
  if (!stored) {
    return false;
  }

  // ----------------------------------------------
  // sha256:HASH
  // ----------------------------------------------

  if (stored.toLowerCase().indexOf('sha256:') === 0) {
    const storedHash = stored.substring(7).toLowerCase();
    return (sha256(input).toLowerCase() === storedHash);
  }

  // ----------------------------------------------
  // SHA-256 64 digit
  // ----------------------------------------------

  if (/^[a-f0-9]{64}$/i.test(stored)) {
    return (sha256(input).toLowerCase() === stored.toLowerCase());
  }

  // ----------------------------------------------
  // Plain text
  // ----------------------------------------------

  return input === stored;
}

function createPasswordHash(password) {
  return ('sha256:' + sha256(password));
}

// ======================================================
// SESSION TOKEN
// ======================================================

function createSessionToken() {
  const expiry = Date.now() + SESSION_TTL_MS;
  return (Utilities.getUuid() + '.' + expiry);
}

function isTokenExpired(token) {
  if (!token) {
    return true;
  }
  const parts = token.split('.');
  if (parts.length < 2) {
    return true;
  }
  const expiry = Number(parts[parts.length - 1]);
  if (!expiry) {
    return true;
  }
  return (Date.now() > expiry);
}

// ======================================================
// LOGIN
// ======================================================

function verifyLogin(id, password) {
  id = clean(id);
  password = clean(password);
  if (!id || !password) {
    return {
      success: false,
      message: 'ID dan password wajib diisi.'
    };
  }
  const sheetUser = getSheet('Data_User');
  const data = sheetUser.getDataRange().getValues();

  for (let i = 1; i < data.length; i++) {
    const dbID = clean(data[i][0]);
    const dbPass = clean(data[i][1]);

    if (id === dbID && passwordMatches(password, dbPass)) {
      const role = clean(data[i][2]);
      const nama = clean(data[i][3]);
      const kelas = clean(data[i][4]);
      if (role !== 'Siswa' && role !== 'Guru') {
        return {
          success: false,
          message: 'Role pengguna tidak valid.'
        };
      }
      const token = createSessionToken();

      // Kolom F
      sheetUser.getRange(i + 1, 6).setValue(token);
      return {
        success: true,
        id: dbID,
        role: role,
        nama: nama,
        kelas: kelas,
        token: token
      };
    }
  }

  return {
    success: false,
    message: 'ID atau Password salah!'
  };
}

// ======================================================
// VERIFY TOKEN
// ======================================================

function verifyToken(token) {
  token = clean(token);
  if (!token) {
    return null;
  }
  if (isTokenExpired(token)) {
    clearToken(token);
    return null;
  }
  const sheetUser = getSheet('Data_User');
  const data = sheetUser.getDataRange().getValues();

  for (let i = 1; i < data.length; i++) {
    const storedToken = clean(data[i][5]);

    if (storedToken && storedToken === token) {
      return {
        id: clean(data[i][0]),
        role: clean(data[i][2]),
        nama: clean(data[i][3]),
        kelas: clean(data[i][4])
      };
    }
  }

  return null;
}

// ======================================================
// ROLE CHECK
// ======================================================

function requireRole(token, expectedRole) {
  const user = verifyToken(token);
  if (!user) {
    return {
      ok: false,
      error: 'Session tidak valid atau telah berakhir.'
    };
  }
  if (user.role !== expectedRole) {
    return {
      ok: false,
      error: 'Unauthorized.'
    };
  }
  return {
    ok: true,
    user: user
  };
}

// ======================================================
// CLEAR TOKEN
// ======================================================

function clearToken(token) {
  if (!token) {
    return false;
  }
  const sheetUser = getSheet('Data_User');
  const data = sheetUser.getDataRange().getValues();

  for (let i = 1; i < data.length; i++) {
    if (clean(data[i][5]) === token) {
      sheetUser.getRange(i + 1, 6).clearContent();
      return true;
    }
  }

  return false;
}

// ======================================================
// LOGOUT
// ======================================================

function logout(token) {
  clearToken(token);
  return {
    success: true
  };
}

// ======================================================
// ATTENDANCE
// ======================================================

function calculateAttendance(studentId, studentClass) {
  const data = readAttendance_(studentClass);
  return summarizeAttendance_(data.meetings.length, data.absences[studentId]);
}

// ======================================================
// HELPER BERSAMA
// (dipakai dashboard, nilai, rekap kehadiran, pembinaan, dan export)
// ======================================================

// Nilai kosong -> null, selain itu angka.
function parseScore_(raw) {
  return raw === '' || raw === null || raw === undefined ? null : Number(raw);
}

// Siswa (semua kelas bila className kosong); urut abjad kecuali sorted === false.
function getStudentList_(className, sorted) {
  const userData = getSheet('Data_User').getDataRange().getValues();
  const list = [];
  for (let i = 1; i < userData.length; i++) {
    const id = clean(userData[i][0]);
    const role = clean(userData[i][2]);
    const kelas = clean(userData[i][4]);
    if (role !== 'Siswa' || !id) {
      continue;
    }
    if (className && kelas !== className) {
      continue;
    }
    list.push({
      id: id,
      nama: clean(userData[i][3]),
      kelas: kelas
    });
  }
  if (sorted !== false) {
    list.sort(function(a, b) {
      return a.nama.localeCompare(b.nama, 'id');
    });
  }
  return list;
}

function getStudentMap_() {
  const map = {};
  getStudentList_('').forEach(function(student) {
    map[student.id] = student;
  });
  return map;
}

// Pertemuan sebuah kelas (dari Jurnal_Mengajar) dan ketidakhadiran per siswa:
// absences[idSiswa][idJurnal] = 'S' | 'I' | 'A' | ''.
// Satu siswa hanya dihitung sekali per pertemuan (catatan pertama yang dipakai).
function readAttendance_(className) {
  const jurnalData = getSheet('Jurnal_Mengajar').getDataRange().getValues();
  const meetings = [];
  const meetingIds = {};
  for (let i = 1; i < jurnalData.length; i++) {
    const jurnalId = clean(jurnalData[i][0]);
    const kelas = clean(jurnalData[i][2]);
    if (jurnalId && kelas === className) {
      meetings.push({
        id: jurnalId,
        time: toTime_(jurnalData[i][1]),
        tanggal: formatDate(jurnalData[i][1]),
        topik: clean(jurnalData[i][3])
      });
      meetingIds[jurnalId] = true;
    }
  }
  meetings.sort(function(a, b) {
    return a.time - b.time;
  });

  const absenData = getSheet('Rekap_Ketidakhadiran').getDataRange().getValues();
  const absences = {};
  const absenceNotes = {};
  for (let i = 1; i < absenData.length; i++) {
    const jurnalId = clean(absenData[i][0]);
    const studentId = clean(absenData[i][2]);
    const status = clean(absenData[i][3]).toLowerCase();
    const note = clean(absenData[i][4]);
    if (!meetingIds[jurnalId]) {
      continue;
    }
    if (!absences[studentId]) {
      absences[studentId] = {};
      absenceNotes[studentId] = {};
    }
    if (absences[studentId][jurnalId] !== undefined) {
      continue;
    }
    absences[studentId][jurnalId] = status === 'sakit' ? 'S' : status === 'izin' ? 'I' : status === 'alpa' ? 'A' : '';
    absenceNotes[studentId][jurnalId] = note;
  }
  return {
    meetings: meetings,
    absences: absences,
    absenceNotes: absenceNotes
  };
}

// Menambahkan kolom keterangan tanpa mengubah empat kolom lama.
function ensureAttendanceDetailColumn_() {
  const sheet = getSheet('Rekap_Ketidakhadiran');
  if (sheet.getLastColumn() < 5 || !clean(sheet.getRange(1, 5).getValue())) {
    sheet.getRange(1, 5).setValue('Keterangan');
  }
}

function summarizeAttendance_(totalPertemuan, absence) {
  absence = absence || {};
  let sakit = 0;
  let izin = 0;
  let alpa = 0;
  Object.keys(absence).forEach(function(jurnalId) {
    if (absence[jurnalId] === 'S') {
      sakit++;
    } else if (absence[jurnalId] === 'I') {
      izin++;
    } else if (absence[jurnalId] === 'A') {
      alpa++;
    }
  });
  const hadir = Math.max(0, totalPertemuan - sakit - izin - alpa);
  // Persentase presensi aktual tetap menghitung Sakit/Izin sebagai tidak hadir.
  const percentage = totalPertemuan > 0 ? Math.round((hadir / totalPertemuan) * 100) : 0;
  // Bonus hanya berkurang karena Alpa. Sakit dan Izin tidak mengurangi bonus.
  const bonusPercentage = totalPertemuan > 0
    ? Math.round(((totalPertemuan - Math.min(alpa, totalPertemuan)) / totalPertemuan) * 10000) / 100
    : 100;
  return {
    totalPertemuan: totalPertemuan,
    hadir: hadir,
    sakit: sakit,
    izin: izin,
    alpa: alpa,
    percentage: percentage,
    bonusPercentage: bonusPercentage
  };
}

// Pengumpulan tugas satu siswa: { idTugas: { tanggal, link, nilai } }.
function getStudentSubmissions_(studentId) {
  const nilaiData = getSheet('Pengumpulan_Nilai').getDataRange().getValues();
  const submissions = {};
  for (let i = 1; i < nilaiData.length; i++) {
    const idTugas = clean(nilaiData[i][1]);
    if (clean(nilaiData[i][2]) === studentId && idTugas) {
      submissions[idTugas] = {
        tanggal: formatDate(nilaiData[i][0]),
        link: clean(nilaiData[i][3]),
        nilai: parseScore_(nilaiData[i][4])
      };
    }
  }
  return submissions;
}

// Nilai banyak siswa: { idSiswa: { idTugas: nilai } }.
// Bila ada data ganda, baris terakhir yang dipakai.
function readScoreMap_(students, tasks) {
  const map = {};
  const taskIds = {};
  students.forEach(function(student) {
    map[student.id] = {};
  });
  tasks.forEach(function(task) {
    taskIds[task.id_tugas] = true;
  });
  const nilaiData = getSheet('Pengumpulan_Nilai').getDataRange().getValues();
  for (let i = 1; i < nilaiData.length; i++) {
    const taskId = clean(nilaiData[i][1]);
    const studentId = clean(nilaiData[i][2]);
    if (!map[studentId] || !taskIds[taskId]) {
      continue;
    }
    map[studentId][taskId] = parseScore_(nilaiData[i][4]);
  }
  return map;
}

function normalizeTaskType_(rawType) {
  const value = clean(rawType).toLowerCase();
  const types = Object.keys(TASK_CATEGORY_WEIGHTS);
  for (let i = 0; i < types.length; i++) {
    if (types[i].toLowerCase() === value) return types[i];
  }
  // Backward compatibility untuk tugas lama yang belum memiliki jenis.
  return 'Exercise';
}

// own dapat berupa map nilai (number/null) atau map submission ({ nilai, ... }).
// Properti yang tidak ada berarti belum mengumpulkan; properti bernilai null
// berarti sudah mengumpulkan tetapi belum dinilai.
function calculateFinalScore_(own, tasks, attendanceBonusPercentage) {
  own = own || {};
  tasks = tasks || [];
  const categories = {};
  Object.keys(TASK_CATEGORY_WEIGHTS).forEach(function(type) {
    categories[type] = {
      type: type,
      baseWeight: TASK_CATEGORY_WEIGHTS[type],
      averageScore: null,
      effectiveWeight: 0,
      contribution: 0,
      eligibleTasks: 0,
      gradedTasks: 0,
      overdueMissingTasks: 0,
      pendingTasks: 0,
      sum: 0
    };
  });

  tasks.forEach(function(task) {
    const type = normalizeTaskType_(task.jenis_tugas);
    const category = categories[type];
    const hasSubmission = Object.prototype.hasOwnProperty.call(own, task.id_tugas);
    const entry = own[task.id_tugas];
    const rawScore = entry && typeof entry === 'object' && Object.prototype.hasOwnProperty.call(entry, 'nilai')
      ? entry.nilai
      : entry;
    const parsedScore = parseScore_(rawScore);
    const hasValidGrade = parsedScore !== null && Number.isFinite(Number(parsedScore));

    if (hasValidGrade) {
      category.sum += Number(parsedScore);
      category.eligibleTasks++;
      category.gradedTasks++;
    } else if (!hasSubmission && task.isExpired) {
      // Tugas yang sudah melewati deadline dan tidak dikumpulkan dihitung 0.
      category.eligibleTasks++;
      category.overdueMissingTasks++;
    } else {
      // Belum jatuh tempo atau sudah dikumpulkan tetapi belum dinilai.
      category.pendingTasks++;
    }
  });

  let activeWeightTotal = 0;
  Object.keys(categories).forEach(function(type) {
    const category = categories[type];
    if (category.eligibleTasks > 0) {
      category.averageScore = Math.round((category.sum / category.eligibleTasks) * 100) / 100;
      activeWeightTotal += category.baseWeight;
    }
  });

  let averageScore = null;
  let taskContribution = null;
  if (activeWeightTotal > 0) {
    let totalCategoryContribution = 0;
    Object.keys(categories).forEach(function(type) {
      const category = categories[type];
      if (category.averageScore === null) return;
      // Normalisasi hanya pada kategori yang sudah memiliki tugas yang layak dihitung.
      category.effectiveWeight = (category.baseWeight / activeWeightTotal) * SCORE_WEIGHT;
      category.contribution = Math.round(category.averageScore * category.effectiveWeight * 100) / 100;
      totalCategoryContribution += category.contribution;
    });
    // Kontribusi tugas sama dengan jumlah kontribusi kategori pada tabel rincian.
    taskContribution = Math.round(totalCategoryContribution * 100) / 100;
    averageScore = Math.round((taskContribution / SCORE_WEIGHT) * 100) / 100;
  }

  const safeAttendanceBonus = Number.isFinite(Number(attendanceBonusPercentage))
    ? Math.max(0, Math.min(100, Number(attendanceBonusPercentage)))
    : 100;
  const attendanceContribution = Math.round(safeAttendanceBonus * ATTENDANCE_WEIGHT * 100) / 100;
  const finalScore = averageScore === null
    ? null
    : Math.round((taskContribution + attendanceContribution) * 100) / 100;

  const categoryResults = Object.keys(categories).map(function(type) {
    const category = categories[type];
    return {
      type: category.type,
      baseWeight: Math.round(category.baseWeight * 10000) / 100,
      effectiveWeight: Math.round(category.effectiveWeight * 10000) / 100,
      averageScore: category.averageScore,
      contribution: category.averageScore === null ? null : category.contribution,
      eligibleTasks: category.eligibleTasks,
      gradedTasks: category.gradedTasks,
      overdueMissingTasks: category.overdueMissingTasks,
      pendingTasks: category.pendingTasks
    };
  });

  return {
    averageScore: averageScore,
    finalScore: finalScore,
    taskContribution: taskContribution,
    attendanceBonusPercentage: safeAttendanceBonus,
    attendanceContribution: attendanceContribution,
    categories: categoryResults
  };
}
// ======================================================
// MATERIALS
// ======================================================

function getAllMaterials() {
  const sheet = getSheet('Materi');
  const data = sheet.getDataRange().getValues();
  const result = [];

  for (let i = 1; i < data.length; i++) {
    const idPertemuan = clean(data[i][0]);
    const topik = clean(data[i][1]);
    const deskripsi = clean(data[i][2]);
    const link = clean(data[i][3]);
    if (!idPertemuan && !topik && !deskripsi && !link) {
      continue;
    }
    result.push({
      id_pertemuan: idPertemuan,
      topik: topik,
      deskripsi: deskripsi,
      link: link
    });
  }

  return result;
}

// ======================================================
// TASKS
// ======================================================

// Tambahkan kolom Jenis Tugas tanpa menggeser / mengubah kolom lama.
// Tugas historis yang belum memiliki jenis diberi default Exercise.
function ensureTaskTypeColumn_() {
  const sheet = getSheet('Tugas');
  const lastColumn = Math.max(sheet.getLastColumn(), 6);
  const headers = sheet.getRange(1, 1, 1, lastColumn).getValues()[0];
  let column = headers.findIndex(function(header) {
    return clean(header).toLowerCase() === 'jenis tugas';
  }) + 1;
  if (!column) {
    column = lastColumn + 1;
    sheet.getRange(1, column).setValue('Jenis Tugas');
  }
  const lastRow = sheet.getLastRow();
  if (lastRow >= 2) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    const types = sheet.getRange(2, column, lastRow - 1, 1).getValues();
    for (let i = 0; i < ids.length; i++) {
      if (clean(ids[i][0]) && !clean(types[i][0])) {
        sheet.getRange(i + 2, column).setValue('Exercise');
      }
    }
  }
  return column;
}

function getAllTasks() {
  const sheet = getSheet('Tugas');
  const taskTypeColumn = ensureTaskTypeColumn_();
  const data = sheet.getDataRange().getValues();
  const result = [];
  const todayISO = Utilities.formatDate(new Date(), APP_TIMEZONE, 'yyyy-MM-dd');

  for (let i = 1; i < data.length; i++) {
    const idTugas = clean(data[i][0]);
    const pertemuan = clean(data[i][1]);
    const judul = clean(data[i][2]);
    const deskripsi = clean(data[i][3]);
    if (!idTugas) {
      continue;
    }
    const rawStatus = clean(data[i][5]).toLowerCase();

    result.push({
      id_tugas: idTugas,
      pertemuan: pertemuan,
      judul: judul,
      deskripsi: deskripsi,
      jenis_tugas: normalizeTaskType_(data[i][taskTypeColumn - 1]),
      deadline: formatDate(data[i][4]),
      deadlineISO: formatDate(data[i][4], 'yyyy-MM-dd'),
      isExpired: !!formatDate(data[i][4], 'yyyy-MM-dd') && formatDate(data[i][4], 'yyyy-MM-dd') < todayISO,
      status: rawStatus === 'open' ? 'Open' : 'Close'
    });
  }

  return result;
}

// ======================================================
// STUDENT DASHBOARD
// ======================================================

function getStudentDashboard(token) {
  const auth = requireRole(token, 'Siswa');
  if (!auth.ok) {
    return {
      error: auth.error
    };
  }
  const user = auth.user;

  // ----------------------------------------------------
  // ATTENDANCE
  // ----------------------------------------------------

  const attendanceData = readAttendance_(user.kelas);
  const attendance = summarizeAttendance_(attendanceData.meetings.length, attendanceData.absences[user.id]);
  const attendanceHistory = attendanceData.meetings
    .filter(function(meeting) {
      return attendanceData.absences[user.id] && attendanceData.absences[user.id][meeting.id];
    })
    .map(function(meeting) {
      const code = attendanceData.absences[user.id][meeting.id];
      return {
        tanggal: meeting.tanggal,
        topik: meeting.topik,
        status: code === 'S' ? 'Sakit' : code === 'I' ? 'Izin' : code === 'A' ? 'Alpa' : 'Tidak Hadir',
        keterangan: attendanceData.absenceNotes[user.id] && attendanceData.absenceNotes[user.id][meeting.id]
          ? attendanceData.absenceNotes[user.id][meeting.id]
          : 'Tidak ada keterangan tambahan.'
      };
    })
    .reverse();

  // ----------------------------------------------------
  // MATERIAL
  // ----------------------------------------------------

  const materi = getAllMaterials();

  // ----------------------------------------------------
  // TASK
  // ----------------------------------------------------

  const tugas = getAllTasks();
  const submissions = getStudentSubmissions_(user.id);

  const tugasResult = [];
  const nilaiResult = [];
  let gradedScoreCount = 0;

  tugas.forEach(function(task) {
    const submission = submissions[task.id_tugas];
    const isSubmitted = !!submission;

    tugasResult.push({
      id_tugas: task.id_tugas,
      pertemuan: task.pertemuan,
      judul: task.judul,
      deskripsi: task.deskripsi,
      jenis_tugas: task.jenis_tugas,
      deadline: task.deadline,
      status: task.status,
      isSubmitted: isSubmitted,
      submissionLink: submission ? submission.link : '',
      submissionDate: submission ? submission.tanggal : '',
      nilai: submission ? submission.nilai : null
    });

    if (submission) {
      nilaiResult.push({
        tanggal: submission.tanggal,
        judul: task.judul,
        nilai: submission.nilai === null ? 'Menunggu' : submission.nilai
      });
      if (submission.nilai !== null && !isNaN(Number(submission.nilai))) {
        gradedScoreCount++;
      }
    }
  });

  // Gunakan kalkulator nilai yang sama dengan dashboard guru agar
  // Weighted Task Average siswa dan guru selalu identik.
  // Attendance Bonus tetap dihitung terpisah dari averageTaskScore.
  const scoreSummary = calculateFinalScore_(submissions, tugas, attendance.bonusPercentage);

  // ----------------------------------------------------
  // QUOTE
  // ----------------------------------------------------

  const quotes = [
    'Belajar sedikit setiap hari tetap membawa kita lebih jauh.',
    'Kesalahan adalah bagian dari proses menjadi lebih baik.',
    'Konsistensi lebih penting daripada belajar sekali dalam jumlah besar.',
    'Progress kecil tetap merupakan progress.',
    'Belajar hari ini adalah investasi untuk kemampuanmu di masa depan.'
  ];

  const quote = quotes[Math.floor(Math.random() * quotes.length)];

  return {
    success: true,
    user: user,
    totalPertemuan: attendance.totalPertemuan,
    hadir: attendance.hadir,
    sakit: attendance.sakit,
    izin: attendance.izin,
    alpa: attendance.alpa,
    attendancePercentage: attendance.percentage,
    attendanceHistory: attendanceHistory,
    materi: materi,
    tugas: tugasResult,
    nilai: nilaiResult,
    averageTaskScore: scoreSummary.averageScore,
    totalGradedTasks: gradedScoreCount,
    totalSubmittedTasks: nilaiResult.length,
    quote: quote
  };
}

// ======================================================
// TEACHER - TASK MANAGEMENT AND REVIEW
// ======================================================

function createTask(token, payload) {
  const auth = requireRole(token, 'Guru');
  if (!auth.ok) {
    return { success: false, message: auth.error };
  }
  payload = payload || {};
  const pertemuan = clean(payload.pertemuan);
  const judul = clean(payload.judul);
  const deskripsi = clean(payload.deskripsi);
  const jenisTugasInput = clean(payload.jenis_tugas);
  const jenisTugas = normalizeTaskType_(jenisTugasInput);
  const deadline = parseInputDate(clean(payload.deadline));
  let idTugas = clean(payload.id_tugas);
  const statusRaw = clean(payload.status).toLowerCase();
  const status = statusRaw === 'close' || statusRaw === 'closed' ? 'Close' : 'Open';

  if (!judul || !pertemuan || !deadline) {
    return { success: false, message: 'Pertemuan, judul tugas, dan deadline wajib diisi.' };
  }
  const isValidTaskType = Object.keys(TASK_CATEGORY_WEIGHTS).some(function(type) {
    return type.toLowerCase() === jenisTugasInput.toLowerCase();
  });
  if (!isValidTaskType) {
    return { success: false, message: 'Jenis tugas wajib dipilih dari daftar yang tersedia.' };
  }
  if (!idTugas) {
    idTugas = 'TGS-' + Date.now();
  }

  const sheet = getSheet('Tugas');
  const taskTypeColumn = ensureTaskTypeColumn_();
  const data = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (clean(data[i][0]) === idTugas) {
      return { success: false, message: 'ID tugas sudah digunakan. Gunakan ID lain.' };
    }
  }

  const newRow = [idTugas, pertemuan, judul, deskripsi, deadline, status];
  while (newRow.length < taskTypeColumn) newRow.push('');
  newRow[taskTypeColumn - 1] = jenisTugas;
  sheet.appendRow(newRow);
  return { success: true, message: 'Tugas berhasil ditambahkan.', id_tugas: idTugas };
}

function setTaskStatus(token, idTugas, status) {
  const auth = requireRole(token, 'Guru');
  if (!auth.ok) {
    return { success: false, message: auth.error };
  }
  idTugas = clean(idTugas);
  status = clean(status).toLowerCase() === 'open' ? 'Open' : 'Close';
  const sheet = getSheet('Tugas');
  const data = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) {
    if (clean(data[i][0]) === idTugas) {
      sheet.getRange(i + 1, 6).setValue(status);
      return { success: true, message: status === 'Open' ? 'Tugas dibuka kembali.' : 'Tugas ditutup.' };
    }
  }
  return { success: false, message: 'Tugas tidak ditemukan.' };
}

function getTeacherTaskPanel(token) {
  const auth = requireRole(token, 'Guru');
  if (!auth.ok) {
    return { success: false, error: auth.error };
  }

  const tasks = getAllTasks();
  const students = getStudentList_('');
  const classNames = Array.from(new Set(students.map(function(student) {
    return student.kelas || 'Tanpa Kelas';
  }))).sort(function(a, b) {
    return a.localeCompare(b, 'id');
  });
  const studentMap = {};
  students.forEach(function(student) {
    studentMap[student.id] = student;
  });
  const grouped = {};
  tasks.forEach(function(task) { grouped[task.id_tugas] = []; });

  const submissions = getSheet('Pengumpulan_Nilai').getDataRange().getValues();
  for (let i = 1; i < submissions.length; i++) {
    const taskId = clean(submissions[i][1]);
    const studentId = clean(submissions[i][2]);
    if (!grouped[taskId]) {
      continue;
    }
    const student = studentMap[studentId];
    grouped[taskId].push({
      id_tugas: taskId,
      id_siswa: studentId,
      nama: student ? student.nama : studentId,
      kelas: student ? student.kelas : '',
      tanggal: formatDate(submissions[i][0]),
      link: clean(submissions[i][3]),
      nilai: parseScore_(submissions[i][4])
    });
  }

  const taskResults = tasks.map(function(task) {
    const list = grouped[task.id_tugas] || [];
    const graded = list.filter(function(item) { return item.nilai !== null; }).length;
    return {
      id_tugas: task.id_tugas,
      pertemuan: task.pertemuan,
      judul: task.judul,
      deskripsi: task.deskripsi,
      jenis_tugas: task.jenis_tugas,
      deadline: task.deadline,
      deadlineISO: task.deadlineISO,
      isExpired: task.isExpired,
      status: task.status,
      totalSubmitted: list.length,
      totalGraded: graded,
      submissions: list
    };
  });

  return {
    success: true,
    tasks: taskResults,
    classes: classNames,
    students: students.map(function(student) {
      return {
        id_siswa: student.id,
        nama: student.nama,
        kelas: student.kelas || 'Tanpa Kelas'
      };
    })
  };
}

// ======================================================
// STUDENT SUBMIT TASK
// ======================================================

function submitTask(token, idTugas, link) {
  const auth = requireRole(token, 'Siswa');
  if (!auth.ok) {
    return {
      success: false,
      message: auth.error
    };
  }
  const user = auth.user;
  idTugas = clean(idTugas);
  link = clean(link);
  if (!idTugas || !link) {
    return {
      success: false,
      message: 'ID tugas dan link wajib diisi.'
    };
  }
  if (!isValidUrl(link)) {
    return {
      success: false,
      message: 'Link tugas tidak valid.'
    };
  }

  // ----------------------------------------------------
  // CHECK TASK
  // ----------------------------------------------------

  const sheetTugas = getSheet('Tugas');
  const tugasData = sheetTugas.getDataRange().getValues();
  let taskFound = false;
  let taskOpen = false;
  let taskDeadlineISO = '';

  for (let i = 1; i < tugasData.length; i++) {
    if (clean(tugasData[i][0]) === idTugas) {
      taskFound = true;
      taskOpen = clean(tugasData[i][5]).toLowerCase() === 'open';
      taskDeadlineISO = formatDate(tugasData[i][4], 'yyyy-MM-dd');
      break;
    }
  }

  if (!taskFound) {
    return {
      success: false,
      message: 'Tugas tidak ditemukan.'
    };
  }
  if (!taskOpen) {
    return {
      success: false,
      message: 'Tugas sudah ditutup.'
    };
  }
  const todayISO = Utilities.formatDate(new Date(), APP_TIMEZONE, 'yyyy-MM-dd');
  if (taskDeadlineISO && todayISO > taskDeadlineISO) {
    return {
      success: false,
      message: 'Deadline pengumpulan tugas sudah lewat.'
    };
  }

  // ----------------------------------------------------
  // CHECK DUPLICATE
  // ----------------------------------------------------

  const sheetNilai = getSheet('Pengumpulan_Nilai');
  const nilaiData = sheetNilai.getDataRange().getValues();

  for (let i = 1; i < nilaiData.length; i++) {
    if (clean(nilaiData[i][1]) === idTugas && clean(nilaiData[i][2]) === user.id) {
      return {
        success: false,
        message: 'Tugas ini sudah pernah dikumpulkan.'
      };
    }
  }

  // ----------------------------------------------------
  // SAVE
  // ----------------------------------------------------

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    sheetNilai.appendRow([
      new Date(),
      idTugas,
      user.id,
      link,
      ''
    ]);
  } finally {
    lock.releaseLock();
  }
  return {
    success: true,
    message: 'Tugas berhasil dikumpulkan!'
  };
}

// ======================================================
// TEACHER DASHBOARD
// ======================================================

function getTeacherDashboard(token) {
  const auth = requireRole(token, 'Guru');
  if (!auth.ok) {
    return {
      error: auth.error
    };
  }
  const user = auth.user;
  const studentsByClass = {};
  let totalStudents = 0;

  getStudentList_('', false).forEach(function(student) {
    totalStudents++;
    const className = student.kelas || 'Tanpa Kelas';
    if (!studentsByClass[className]) {
      studentsByClass[className] = [];
    }
    studentsByClass[className].push({
      id: student.id,
      nama: student.nama,
      kelas: className
    });
  });

  Object.keys(studentsByClass).forEach(function(kelas) {
    studentsByClass[kelas].sort(function(a, b) {
      return a.nama.localeCompare(b.nama, 'id');
    });
  });

  const classes = Object.keys(studentsByClass).sort();
  const materi = getAllMaterials();
  const sheetJurnal = getSheet('Jurnal_Mengajar');
  const jurnalData = sheetJurnal.getDataRange().getValues();
  let totalPertemuan = 0;
  for (let i = 1; i < jurnalData.length; i++) {
    if (clean(jurnalData[i][0])) {
      totalPertemuan++;
    }
  }

  return {
    success: true,
    user: user,
    totalStudents: totalStudents,
    totalPertemuan: totalPertemuan,
    totalMaterials: materi.length,
    classes: classes,
    studentsByClass: studentsByClass,
    materi: materi
  };
}

// ======================================================
// TEACHER - STUDENT SCORES
// ======================================================

function getTeacherStudentScores(token, studentId) {
  const auth = requireRole(token, 'Guru');
  if (!auth.ok) {
    return {
      error: auth.error
    };
  }
  studentId = clean(studentId);
  if (!studentId) {
    return {
      error: 'Siswa belum dipilih.'
    };
  }

  // ----------------------------------------------------
  // FIND STUDENT
  // ----------------------------------------------------

  const student = getStudentList_('', false).filter(function(item) {
    return item.id === studentId;
  })[0];

  if (!student) {
    return {
      error: 'Data siswa tidak ditemukan.'
    };
  }

  const attendance = calculateAttendance(student.id, student.kelas);
  const tasks = getAllTasks();
  const submissions = getStudentSubmissions_(student.id);

  // ----------------------------------------------------
  // BUILD SCORE LIST
  // ----------------------------------------------------

  const scores = [];
  let totalGraded = 0;
  let totalSubmitted = 0;
  let totalNotSubmitted = 0;
  let sumScores = 0;

  tasks.forEach(function(task) {
    const submission = submissions[task.id_tugas];

    // -----------------------------------------------
    // BELUM SUBMIT
    // -----------------------------------------------

    if (!submission) {
      totalNotSubmitted++;
      return;
    }
    totalSubmitted++;

    // -----------------------------------------------
    // NILAI
    // -----------------------------------------------

    let numericScore = null;

    if (submission.nilai !== null && !isNaN(Number(submission.nilai))) {
      numericScore = Number(submission.nilai);
      totalGraded++;
      sumScores += numericScore;
    }

    // -----------------------------------------------
    // SCORE LIST
    // -----------------------------------------------

    scores.push({
      tanggal: submission.tanggal,
      judul: task.judul,
      jenis_tugas: task.jenis_tugas,
      id_tugas: task.id_tugas,
      pertemuan: task.pertemuan,
      nilai: numericScore,
      submissionLink: submission.link
    });
  });

  // Nilai kategori dan nilai akhir dihitung terpisah per jenis tugas.
  const attendanceScore = attendance.percentage;
  const computed = calculateFinalScore_(submissions, tasks, attendance.bonusPercentage);
  const averageScore = computed.averageScore;
  const finalScore = computed.finalScore;

  return {
    success: true,
    student: student,
    attendance: attendance,
    scores: scores,
    averageScore: averageScore,
    attendanceScore: attendanceScore,
    attendanceBonusPercentage: computed.attendanceBonusPercentage,
    attendanceContribution: computed.attendanceContribution,
    taskContribution: computed.taskContribution,
    categoryScores: computed.categories,
    finalScore: finalScore,
    totalGraded: totalGraded,
    totalSubmitted: totalSubmitted,
    totalNotSubmitted: totalNotSubmitted,
    scoreWeight: SCORE_WEIGHT,
    attendanceWeight: ATTENDANCE_WEIGHT,
    categoryWeights: TASK_CATEGORY_WEIGHTS
  };
}

// ======================================================
// TEACHER - CLASS SCORE SUMMARY
// ======================================================

function getTeacherClassScores(token, className) {
  const auth = requireRole(token, 'Guru');
  if (!auth.ok) {
    return {
      success: false,
      error: auth.error
    };
  }
  className = clean(className);
  if (!className) {
    return {
      success: false,
      error: 'Kelas belum dipilih.'
    };
  }

  const students = getStudentList_(className);
  const attendance = readAttendance_(className);
  const tasks = getAllTasks();
  const scoreMap = readScoreMap_(students, tasks);

  const result = students.map(function(student) {
    const absence = summarizeAttendance_(attendance.meetings.length, attendance.absences[student.id]);
    const score = calculateFinalScore_(scoreMap[student.id], tasks, absence.bonusPercentage);
    return {
      id: student.id,
      nama: student.nama,
      kelas: student.kelas,
      finalScore: score.finalScore,
      averageScore: score.averageScore,
      attendancePercentage: absence.percentage,
      attendanceBonusPercentage: score.attendanceBonusPercentage,
      sakit: absence.sakit,
      izin: absence.izin,
      alpa: absence.alpa
    };
  });

  return {
    success: true,
    kelas: className,
    totalStudents: result.length,
    students: result
  };
}
// ======================================================
// TEACHER - SAVE SCORE
// ======================================================

function saveStudentScore(token, studentId, idTugas, nilai) {
  const auth = requireRole(token, 'Guru');
  if (!auth.ok) {
    return {
      success: false,
      message: auth.error
    };
  }
  studentId = clean(studentId);
  idTugas = clean(idTugas);
  const numericScore = Number(nilai);

  if (isNaN(numericScore) || numericScore < 0 || numericScore > 100) {
    return {
      success: false,
      message: 'Nilai harus berupa angka 0-100.'
    };
  }

  const sheetNilai = getSheet('Pengumpulan_Nilai');
  const data = sheetNilai.getDataRange().getValues();

  // Cari submission terakhir
  for (let i = data.length - 1; i >= 1; i--) {
    const rowTask = clean(data[i][1]);
    const rowStudent = clean(data[i][2]);

    if (rowTask === idTugas && rowStudent === studentId) {
      sheetNilai.getRange(i + 1, 5).setValue(numericScore);
      return {
        success: true,
        message: 'Nilai berhasil disimpan.'
      };
    }
  }

  return {
    success: false,
    message: 'Siswa belum mengumpulkan tugas ini.'
  };
}

// ======================================================
// TEACHER - JOURNAL
// ======================================================

function submitJurnal(token, data) {
  const auth = requireRole(token, 'Guru');
  if (!auth.ok) {
    return {
      success: false,
      message: auth.error
    };
  }
  if (!data) {
    return {
      success: false,
      message: 'Data jurnal tidak ditemukan.'
    };
  }
  const tanggal = parseInputDate(clean(data.tanggal));
  const kelas = clean(data.kelas);
  const topik = clean(data.topik);
  const deskripsi = clean(data.deskripsi);
  const absenList = Array.isArray(data.absenList) ? data.absenList : [];
  if (!tanggal) {
    return {
      success: false,
      message: 'Tanggal wajib diisi.'
    };
  }
  if (!kelas) {
    return {
      success: false,
      message: 'Kelas wajib dipilih.'
    };
  }
  if (!topik) {
    return {
      success: false,
      message: 'Judul materi wajib diisi.'
    };
  }

  // ----------------------------------------------------
  // VALID STUDENTS
  // ----------------------------------------------------

  const validStudents = {};
  getStudentList_(kelas).forEach(function(student) {
    validStudents[student.id] = true;
  });

  // ----------------------------------------------------
  // CLEAN ABSENCES
  // ----------------------------------------------------

  const cleanAbsences = [];
  const seenStudents = {};

  for (let i = 0; i < absenList.length; i++) {
    const id = clean(absenList[i].id);
    const status = clean(absenList[i].status);
    if (!id) {
      continue;
    }
    if (!validStudents[id]) {
      return {
        success: false,
        message: 'Siswa ' + id + ' tidak terdaftar di kelas ' + kelas + '.'
      };
    }
    if ([
      'Sakit',
      'Izin',
      'Alpa'
    ].indexOf(status) === -1) {
      return {
        success: false,
        message: 'Status presensi tidak valid.'
      };
    }
    if (seenStudents[id]) {
      return {
        success: false,
        message: 'Siswa ' + id + ' dimasukkan lebih dari satu kali.'
      };
    }
    seenStudents[id] = true;
    cleanAbsences.push({
      id: id,
      status: status,
      keterangan: clean(absenList[i].keterangan)
    });
  }

  // ----------------------------------------------------
  // SAVE JOURNAL
  // ----------------------------------------------------

  const sheetJurnal = getSheet('Jurnal_Mengajar');
  const sheetAbsen = getSheet('Rekap_Ketidakhadiran');
  ensureAttendanceDetailColumn_();
  const idJurnal = 'JRN-' + Date.now();

  let rawAbsen = cleanAbsences
    .map(function(item) {
      return (item.id + ' (' + item.status + ')');
    })
    .join(', ');

  if (!rawAbsen) {
    rawAbsen = 'Kosong';
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    // Jurnal
    sheetJurnal.appendRow([
      idJurnal,
      tanggal,
      kelas,
      topik,
      deskripsi,
      rawAbsen
    ]);

    // Absen
    cleanAbsences.forEach(function(absen) {
      sheetAbsen.appendRow([
        idJurnal,
        tanggal,
        absen.id,
        absen.status,
        absen.keterangan
      ]);
    });
  } finally {
    lock.releaseLock();
  }

  return {
    success: true,
    message: 'Jurnal dan presensi berhasil disimpan!'
  };
}

// ======================================================
// INITIALIZE SHEETS
// ======================================================

function initializeSheets() {
  const ss = getSS();

  const definitions = {
    'Data_User': [
      'ID',
      'Password',
      'Role',
      'Nama',
      'Kelas',
      'Token'
    ],
    'Materi': [
      'ID Pertemuan',
      'Topik',
      'Deskripsi',
      'Link Materi'
    ],
    'Tugas': [
      'ID Tugas',
      'Pertemuan',
      'Judul Tugas',
      'Deskripsi',
      'Deadline',
      'Status'
    ],
    'Pengumpulan_Nilai': [
      'Tanggal',
      'ID Tugas',
      'ID Siswa',
      'Link Tugas',
      'Nilai'
    ],
    'Jurnal_Mengajar': [
      'ID Jurnal',
      'Tanggal',
      'Kelas',
      'Topik Materi',
      'Deskripsi',
      'Absen'
    ],
    'Rekap_Ketidakhadiran': [
      'ID Jurnal',
      'Tanggal',
      'ID Siswa',
      'Status',
      'Keterangan'
    ],
    'Pembinaan_Siswa': GUIDANCE_HEADERS
  };

  Object.keys(definitions).forEach(function(name) {
    let sheet = ss.getSheetByName(name);

    if (!sheet) {
      sheet = ss.insertSheet(name);
      sheet.getRange(1, 1, 1, definitions[name].length).setValues([
        definitions[name]
      ]);
    }
  });
  ensureAttendanceDetailColumn_();
  ensureTaskTypeColumn_();

  return 'Sheet berhasil diperiksa/dibuat.';
}

// ======================================================
// TAMBAHAN: REKAP KEHADIRAN, PEMBINAAN SISWA, EXPORT
// ======================================================

const GUIDANCE_SHEET_NAME = 'Pembinaan_Siswa';

const GUIDANCE_HEADERS = [
  'ID Pembinaan',
  'ID Siswa',
  'Kelas',
  'Permasalahan',
  'Tanggal Dipanggil',
  'Tindak Lanjut',
  'Dicatat Oleh',
  'Dicatat Pada'
];

// Sheet Pembinaan_Siswa dibuat otomatis jika belum ada.
function getGuidanceSheet() {
  const ss = getSS();
  let sheet = ss.getSheetByName(GUIDANCE_SHEET_NAME);

  if (!sheet) {
    sheet = ss.insertSheet(GUIDANCE_SHEET_NAME);
    sheet.getRange(1, 1, 1, GUIDANCE_HEADERS.length).setValues([
      GUIDANCE_HEADERS
    ]);
  }

  return sheet;
}

function toTime_(value) {
  const date = value instanceof Date ? value : new Date(value);
  return isNaN(date.getTime()) ? 0 : date.getTime();
}

function safeSheetName_(name) {
  return String(name).replace(/[\\\/\?\*\[\]:]/g, '-').substring(0, 31);
}

function getClassNames_() {
  const seen = {};

  getStudentList_('').forEach(function(student) {
    if (student.kelas) {
      seen[student.kelas] = true;
    }
  });

  return Object.keys(seen).sort();
}

// ======================================================
// REKAP KEHADIRAN
// ======================================================

function buildAttendanceRecap_(className) {
  const data = readAttendance_(className);
  const students = getStudentList_(className).map(function(student) {
    const absence = data.absences[student.id] || {};
    const summary = summarizeAttendance_(data.meetings.length, absence);
    return {
      id: student.id,
      nama: student.nama,
      marks: data.meetings.map(function(meeting) {
        return absence[meeting.id] || 'H';
      }),
      sakit: summary.sakit,
      izin: summary.izin,
      alpa: summary.alpa,
      hadir: summary.hadir,
      percentage: summary.percentage
    };
  });
  return {
    meetings: data.meetings.map(function(meeting) {
      return {
        id: meeting.id,
        tanggal: meeting.tanggal,
        topik: meeting.topik
      };
    }),
    students: students
  };
}
function getAttendanceRecap(token, className) {
  const auth = requireRole(token, 'Guru');
  if (!auth.ok) {
    return {
      success: false,
      error: auth.error
    };
  }
  className = clean(className);
  if (!className) {
    return {
      success: false,
      error: 'Kelas belum dipilih.'
    };
  }
  const recap = buildAttendanceRecap_(className);
  return {
    success: true,
    kelas: className,
    meetings: recap.meetings,
    students: recap.students
  };
}

// ======================================================
// PEMBINAAN SISWA
// ======================================================

function readGuidance_(className) {
  const studentMap = getStudentMap_();

  const data = getGuidanceSheet().getDataRange().getValues();
  const list = [];

  for (let i = 1; i < data.length; i++) {
    const id = clean(data[i][0]);
    if (!id) {
      continue;
    }
    const studentId = clean(data[i][1]);
    const student = studentMap[studentId];
    const kelas = student ? student.kelas : clean(data[i][2]);
    if (className && kelas !== className) {
      continue;
    }

    list.push({
      id: id,
      studentId: studentId,
      nama: student ? student.nama : studentId,
      kelas: kelas,
      masalah: clean(data[i][3]),
      tanggal: formatDate(data[i][4]),
      tanggalInput: formatDate(data[i][4], 'yyyy-MM-dd'),
      tindakLanjut: clean(data[i][5]),
      guru: clean(data[i][6]),
      time: toTime_(data[i][4])
    });
  }

  // Terbaru di atas.
  list.sort(function(a, b) {
    return b.time - a.time;
  });

  return list;
}

function getStudentGuidance(token, className) {
  const auth = requireRole(token, 'Guru');
  if (!auth.ok) {
    return {
      success: false,
      error: auth.error
    };
  }
  return {
    success: true,
    records: readGuidance_(clean(className))
  };
}

// Tambah catatan baru (tanpa id) atau ubah catatan (dengan id).
function saveGuidance(token, data) {
  const auth = requireRole(token, 'Guru');
  if (!auth.ok) {
    return {
      success: false,
      message: auth.error
    };
  }
  if (!data) {
    return {
      success: false,
      message: 'Data pembinaan tidak ditemukan.'
    };
  }
  const id = clean(data.id);
  const masalah = clean(data.masalah);
  const tindakLanjut = clean(data.tindakLanjut);
  const tanggal = parseInputDate(clean(data.tanggal));
  if (!tanggal) {
    return {
      success: false,
      message: 'Tanggal dipanggil wajib diisi.'
    };
  }
  if (!masalah) {
    return {
      success: false,
      message: 'Permasalahan wajib diisi.'
    };
  }
  let studentToSave = null;

  if (!id) {
    const studentId = clean(data.studentId);
    const kelas = clean(data.kelas);
    if (!studentId || !kelas) {
      return {
        success: false,
        message: 'Kelas dan siswa wajib dipilih.'
      };
    }

    studentToSave = getStudentList_(kelas).filter(function(student) {
      return student.id === studentId;
    })[0];

    if (!studentToSave) {
      return {
        success: false,
        message: 'Siswa tidak terdaftar di kelas ' + kelas + '.'
      };
    }
  }

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    const sheet = getGuidanceSheet();

    // ------------------------------------------------
    // UBAH
    // ------------------------------------------------

    if (id) {
      const rows = sheet.getDataRange().getValues();

      for (let i = 1; i < rows.length; i++) {
        if (clean(rows[i][0]) === id) {
          // Kolom 4-6: Permasalahan, Tanggal Dipanggil, Tindak Lanjut
          sheet.getRange(i + 1, 4, 1, 3).setValues([[
            masalah,
            tanggal,
            tindakLanjut
          ]]);
          return {
            success: true,
            message: 'Catatan pembinaan berhasil diperbarui.'
          };
        }
      }

      return {
        success: false,
        message: 'Catatan pembinaan tidak ditemukan.'
      };
    }

    // ------------------------------------------------
    // TAMBAH
    // ------------------------------------------------

    sheet.appendRow([
      'PBN-' + Date.now(),
      studentToSave.id,
      studentToSave.kelas,
      masalah,
      tanggal,
      tindakLanjut,
      auth.user.nama,
      new Date()
    ]);

    return {
      success: true,
      message: 'Catatan pembinaan berhasil disimpan.'
    };
  } finally {
    lock.releaseLock();
  }
}

function deleteGuidance(token, id) {
  const auth = requireRole(token, 'Guru');
  if (!auth.ok) {
    return {
      success: false,
      message: auth.error
    };
  }
  id = clean(id);
  if (!id) {
    return {
      success: false,
      message: 'ID catatan tidak valid.'
    };
  }
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);

  try {
    const sheet = getGuidanceSheet();
    const rows = sheet.getDataRange().getValues();

    for (let i = 1; i < rows.length; i++) {
      if (clean(rows[i][0]) === id) {
        sheet.deleteRow(i + 1);
        return {
          success: true,
          message: 'Catatan pembinaan berhasil dihapus.'
        };
      }
    }

    return {
      success: false,
      message: 'Catatan pembinaan tidak ditemukan.'
    };
  } finally {
    lock.releaseLock();
  }
}

// ======================================================
// EXPORT
// ======================================================
// Mengembalikan data berbentuk { filename, sheets: [{ name, rows }] }
// Berkas .xlsx dibuat di browser (SheetJS) pada Index.html.

function getExportData(token, type, className) {
  const auth = requireRole(token, 'Guru');
  if (!auth.ok) {
    return {
      success: false,
      error: auth.error
    };
  }
  type = clean(type);
  className = clean(className);
  const classes = className ? [className] : getClassNames_();
  let prefix = '';
  let sheets = [];

  if (type === 'kehadiran') {
    prefix = 'Rekap_Kehadiran';
    sheets = classes.map(exportAttendanceSheet_);
  } else if (type === 'nilai') {
    prefix = 'Rekap_Nilai';
    sheets = classes.map(exportScoreSheet_);
  } else if (type === 'pembinaan') {
    prefix = 'Catatan_Pembinaan';
    sheets = [exportGuidanceSheet_(className)];
  } else if (type === 'jurnal') {
    prefix = 'Rekap_Jurnal';
    sheets = [exportJournalSheet_(className)];
  } else {
    return {
      success: false,
      error: 'Jenis export tidak dikenali.'
    };
  }

  if (sheets.length === 0) {
    return {
      success: false,
      error: 'Tidak ada data untuk diexport.'
    };
  }
  const classLabel = (className || 'Semua_Kelas').replace(/[^A-Za-z0-9_-]+/g, '_');
  return {
    success: true,
    filename: prefix + '_' + classLabel + '_' + formatDate(new Date(), 'yyyyMMdd'),
    sheets: sheets
  };
}

function exportAttendanceSheet_(kelas) {
  const recap = buildAttendanceRecap_(kelas);
  const header = ['No', 'ID Siswa', 'Nama'];

  recap.meetings.forEach(function(meeting) {
    header.push(meeting.tanggal);
  });

  header.push('Hadir', 'Sakit', 'Izin', 'Alpa', 'Total Pertemuan', 'Kehadiran (%)');
  const rows = [header];

  recap.students.forEach(function(student, index) {
    rows.push([index + 1, student.id, student.nama].concat(student.marks).concat([
      student.hadir,
      student.sakit,
      student.izin,
      student.alpa,
      recap.meetings.length,
      student.percentage
    ]));
  });

  rows.push([]);
  rows.push([
    'Keterangan: H = Hadir, S = Sakit, I = Izin, A = Alpa'
  ]);
  return {
    name: safeSheetName_('Kehadiran ' + kelas),
    rows: rows
  };
}

function exportScoreSheet_(kelas) {
  const students = getStudentList_(kelas);
  const attendance = readAttendance_(kelas);
  const tasks = getAllTasks();
  const scoreMap = readScoreMap_(students, tasks);

  const header = ['No', 'ID Siswa', 'Nama'].concat(tasks.map(function(task) {
    return '[' + task.jenis_tugas + '] ' + (task.judul || task.id_tugas);
  })).concat(['Rata-rata Tugas Berbobot', 'Kehadiran Aktual (%)', 'Kelayakan Bonus (%)', 'Kontribusi Tugas', 'Bonus Kehadiran', 'Nilai Akhir']);
  const rows = [header];

  students.forEach(function(student, index) {
    const own = scoreMap[student.id];
    const absence = summarizeAttendance_(attendance.meetings.length, attendance.absences[student.id]);
    const score = calculateFinalScore_(own, tasks, absence.bonusPercentage);
    const scores = tasks.map(function(task) {
      const hasSubmission = Object.prototype.hasOwnProperty.call(own, task.id_tugas);
      const value = own[task.id_tugas];
      if (!hasSubmission && task.isExpired) return 0;
      return value === null || value === undefined || !Number.isFinite(Number(value)) ? '' : value;
    });
    rows.push([index + 1, student.id, student.nama].concat(scores).concat([
      score.averageScore === null ? '' : score.averageScore,
      absence.percentage,
      score.attendanceBonusPercentage,
      score.taskContribution === null ? '' : score.taskContribution,
      score.attendanceContribution,
      score.finalScore === null ? '' : score.finalScore
    ]));
  });

  rows.push([]);
  rows.push(['Bobot kategori tugas: Exercise 10%; Daily Assessment 20%; Practice 25%; Quiz 5%; Mid-Term Assessment 15%; Final Assessment 20%. Total tugas 95%; Attendance Bonus 5%.']);
  rows.push(['Kategori yang belum memiliki tugas layak hitung dinormalisasi proporsional ke total bobot tugas 95%. Tugas yang sudah dikumpulkan tetapi belum dinilai / belum melewati deadline tidak dihitung; tugas yang lewat deadline dan belum dikumpulkan dihitung 0.']);
  rows.push(['Attendance Bonus = ((Total Pertemuan - Alpa) / Total Pertemuan) x 100 x 5%. Sakit dan Izin tidak mengurangi bonus.']);

  return {
    name: safeSheetName_('Nilai ' + kelas),
    rows: rows
  };
}

function exportGuidanceSheet_(className) {
  const list = readGuidance_(className);

  list.sort(function(a, b) {
    return (a.kelas.localeCompare(b.kelas, 'id') || a.nama.localeCompare(b.nama, 'id') || a.time - b.time);
  });

  const rows = [[
    'No',
    'ID Siswa',
    'Nama',
    'Kelas',
    'Permasalahan',
    'Tanggal Dipanggil',
    'Tindak Lanjut',
    'Dicatat Oleh'
  ]];

  list.forEach(function(item, index) {
    rows.push([
      index + 1,
      item.studentId,
      item.nama,
      item.kelas,
      item.masalah,
      item.tanggal,
      item.tindakLanjut,
      item.guru
    ]);
  });

  return {
    name: 'Pembinaan Siswa',
    rows: rows
  };
}

function exportJournalSheet_(className) {
  const studentMap = getStudentMap_();

  // ----------------------------------------------------
  // KETIDAKHADIRAN PER JURNAL
  // ----------------------------------------------------

  const absenceByJournal = {};
  const absenData = getSheet('Rekap_Ketidakhadiran').getDataRange().getValues();

  for (let i = 1; i < absenData.length; i++) {
    const jurnalId = clean(absenData[i][0]);
    const studentId = clean(absenData[i][2]);
    const status = clean(absenData[i][3]).toLowerCase();
    if (!jurnalId || !studentId) {
      continue;
    }
    if (!absenceByJournal[jurnalId]) {
      absenceByJournal[jurnalId] = {
        seen: {},
        names: [],
        sakit: 0,
        izin: 0,
        alpa: 0
      };
    }
    const group = absenceByJournal[jurnalId];
    if (group.seen[studentId]) {
      continue;
    }
    let label = '';

    if (status === 'sakit') {
      group.sakit++;
      label = 'Sakit';
    } else if (status === 'izin') {
      group.izin++;
      label = 'Izin';
    } else if (status === 'alpa') {
      group.alpa++;
      label = 'Alpa';
    } else {
      continue;
    }

    group.seen[studentId] = true;
    const student = studentMap[studentId];
    group.names.push((student ? student.nama : studentId) + ' (' + label + ')');
  }

  // ----------------------------------------------------
  // JURNAL
  // ----------------------------------------------------

  const jurnalData = getSheet('Jurnal_Mengajar').getDataRange().getValues();
  const items = [];

  for (let i = 1; i < jurnalData.length; i++) {
    const jurnalId = clean(jurnalData[i][0]);
    const kelas = clean(jurnalData[i][2]);
    if (!jurnalId) {
      continue;
    }
    if (className && kelas !== className) {
      continue;
    }
    const group = absenceByJournal[jurnalId] || { names: [], sakit: 0, izin: 0, alpa: 0 };

    items.push({
      time: toTime_(jurnalData[i][1]),
      tanggal: formatDate(jurnalData[i][1]),
      kelas: kelas,
      topik: clean(jurnalData[i][3]),
      deskripsi: clean(jurnalData[i][4]),
      sakit: group.sakit,
      izin: group.izin,
      alpa: group.alpa,
      tidakHadir: group.names.join(', ')
    });
  }

  items.sort(function(a, b) {
    return (a.time - b.time || a.kelas.localeCompare(b.kelas, 'id'));
  });

  const rows = [[
    'No',
    'Tanggal',
    'Kelas',
    'Topik Materi',
    'Deskripsi',
    'Sakit',
    'Izin',
    'Alpa',
    'Siswa Tidak Hadir'
  ]];

  items.forEach(function(item, index) {
    rows.push([
      index + 1,
      item.tanggal,
      item.kelas,
      item.topik,
      item.deskripsi,
      item.sakit,
      item.izin,
      item.alpa,
      item.tidakHadir || '-'
    ]);
  });

  return {
    name: 'Jurnal Mengajar',
    rows: rows
  };
}