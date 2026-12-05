'use strict';

const { handleRequest, ensureGoogleBackends } = require('../local-server');

/**
 * Vercel dynamic API route:
 *   GET  /api/health
 *   POST /api/{nama-fungsi-backend}
 *
 * Node.js API Functions memakai req/res serupa IncomingMessage/ServerResponse.
 */
module.exports = async function vercelApiHandler(req, res) {
  const action = Array.isArray(req.query?.action)
    ? req.query.action.join('/')
    : req.query?.action;

  // Pastikan route yang diterima konsisten, terlepas dari bentuk URL internal Vercel.
  if (action) req.url = `/api/${action}`;

  try {
    await ensureGoogleBackends();
  } catch (error) {
    console.error('[Vercel Google initialization]', error);
    // Handler tetap dijalankan supaya /api/health dapat menunjukkan status false.
  }

  return handleRequest(req, res);
};
