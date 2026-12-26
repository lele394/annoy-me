import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Runs before each test file. Server config reads process.env on import, so the temp
// data directory and test flags must be in place before any test module is evaluated.
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'annoy-test-'));
const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'annoy-backups-'));
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = dataDir;
process.env.BACKUP_DIR = backupDir;
process.env.ORIGIN = 'http://localhost:5173';
process.env.PUSH_ENABLED = 'false';
process.env.LOG_LEVEL = 'error';
process.env.LOCATION_RETENTION_DAYS = '30';
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
