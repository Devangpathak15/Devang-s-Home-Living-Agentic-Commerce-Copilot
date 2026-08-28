// audit.js
// Append-only, in-memory + file-backed audit trail.
// Every money action (proposed, approved, escalated, rejected, executed, failed)
// gets one record here so the whole session is reconstructable afterwards.

const fs = require('fs');
const path = require('path');

const LOG_PATH = path.join(__dirname, '..', 'data', 'audit.log');
let memoryLog = [];

function log(entry) {
  const record = {
    ts: new Date().toISOString(),
    id: 'evt_' + Math.random().toString(36).slice(2, 10),
    ...entry
  };
  memoryLog.push(record);
  try {
    fs.appendFileSync(LOG_PATH, JSON.stringify(record) + '\n');
  } catch (e) {
    memoryLog.push({
      ts: new Date().toISOString(),
      id: 'evt_' + Math.random().toString(36).slice(2, 10),
      type: 'AUDIT_WRITE_FAILURE',
      error: e.message
    });
  }
  return record;
}

function all() {
  return memoryLog;
}

function reset() {
  memoryLog = [];
  try { fs.writeFileSync(LOG_PATH, ''); } catch (e) { /* non-fatal */ }
}

module.exports = { log, all, reset };
