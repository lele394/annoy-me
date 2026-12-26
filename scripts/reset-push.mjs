#!/usr/bin/env node
// Clear push subscriptions and pending push jobs (use after rotating VAPID keys).
// Clients re-register automatically the next time the app is opened.
import { loadEnv, openAppDb } from './_lib.mjs';

loadEnv();
const db = openAppDb();
db.exec("UPDATE push_jobs SET status = 'cancelled' WHERE status = 'pending'");
db.exec('DELETE FROM push_subscriptions');
db.close();
console.log('Push subscriptions cleared. Open the app on each device to register notifications again.');
