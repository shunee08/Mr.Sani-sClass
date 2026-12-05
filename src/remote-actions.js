'use strict';

// Hanya fungsi yang memang dipanggil oleh frontend yang boleh diakses melalui HTTP.
module.exports = new Set([
  'verifyLogin',
  'verifyToken',
  'logout',
  'getStudentDashboard',
  'submitTask',
  'getTeacherTaskPanel',
  'createTask',
  'setTaskStatus',
  'saveStudentScore',
  'getTeacherDashboard',
  'getTeacherClassScores',
  'getTeacherStudentScores',
  'submitJurnal',
  'getAttendanceRecap',
  'getStudentGuidance',
  'saveGuidance',
  'deleteGuidance',
  'getExportData'
]);
