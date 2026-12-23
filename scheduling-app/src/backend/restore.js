"use strict";
//
// Restore the database from a backup archive. Replaces the live data.
//
//   sudo systemctl stop catalyst-api
//   npm run restore -- /srv/backups/catalyst-<STAMP>.archive.gz
//   sudo systemctl start catalyst-api
//
// Before touching anything it saves the current data as a pre-restore archive
// next to the one being restored, so a restore of the wrong file can itself be
// undone. Then it asks you to type "yes".
//
// See docs/RECOVERY.md for when and how to use this.

const path = require("path");
const fs = require("fs");
const readline = require("readline");
const { spawnSync } = require("child_process");
const mongoose = require("mongoose");

require("dotenv").config({ path: path.join(__dirname, ".env") });

const DB_NAME = process.env.DB_NAME || "test"; // same default as backup.js
const PORT = process.env.PORT || 3001;
const COLLECTIONS = [
  "staffs", "users", "availabilities", "schedules",
  "events", "templates", "requests", "notifications", "counters",
];

function fail(message) {
  console.error(`\nRESTORE STOPPED: ${message}`);
  process.exit(1);
}

function run(cmd, args) {
  const result = spawnSync(cmd, args, { stdio: ["ignore", "inherit", "inherit"] });
  if (result.error?.code === "ENOENT") fail(`${cmd} is not installed or not on PATH`);
  if (result.error) fail(result.error.message);
  if (result.status !== 0) fail(`${cmd} exited with code ${result.status}`);
}

function ask(question) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => rl.question(question, answer => { rl.close(); resolve(answer.trim()); }));
}

async function counts(uri) {
  await mongoose.connect(uri);
  const db = mongoose.connection.getClient().db(DB_NAME);
  const out = {};
  for (const c of COLLECTIONS) out[c] = await db.collection(c).countDocuments();
  await mongoose.disconnect();
  return out;
}

(async () => {
  const uri = process.env.MONGODB_URI;
  if (!uri) fail("MONGODB_URI not found in .env");

  const archive = process.argv[2];
  if (!archive) fail("say which backup to restore:  npm run restore -- <archive file>");
  if (!fs.existsSync(archive)) fail(`no such file: ${archive}`);

  // Writes made while restoring would mix new data into the old. If the API
  // answers, it's still running.
  const apiUp = await fetch(`http://127.0.0.1:${PORT}/api/health`, { signal: AbortSignal.timeout(2000) })
    .then(() => true, () => false);
  if (apiUp) fail("the API is still running. Stop it first:  sudo systemctl stop catalyst-api");

  console.log(`backup   : ${path.basename(archive)}  (${(fs.statSync(archive).size / 1024).toFixed(1)} KB)`);
  console.log(`database : ${DB_NAME}\n`);
  const before = await counts(uri);
  console.log("live data now:");
  for (const c of COLLECTIONS) console.log(`   ${c.padEnd(15)} ${String(before[c]).padStart(5)}`);

  console.log("\nThis REPLACES the live data with the backup. Anything saved since that backup is lost.");
  if ((await ask('Type "yes" to restore: ')) !== "yes") fail("nothing was changed");

  // A copy of what's there now, so this restore can be undone.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-").replace(/-\d{3}Z$/, "Z");
  const safety = path.join(path.dirname(path.resolve(archive)), `pre-restore-${stamp}.archive.gz`);
  console.log(`\nsaving current data to ${safety}`);
  run("mongodump", ["--uri", uri, "--db", DB_NAME, `--archive=${safety}`, "--gzip", "--quiet"]);

  console.log("restoring…");
  run("mongorestore", ["--uri", uri, `--archive=${archive}`, "--gzip", "--drop", `--nsInclude=${DB_NAME}.*`, "--quiet"]);

  const after = await counts(uri);
  console.log("\ncollection       before   after");
  for (const c of COLLECTIONS) {
    console.log(`   ${c.padEnd(15)} ${String(before[c]).padStart(5)}  ${String(after[c]).padStart(6)}`);
  }

  console.log(`\nDONE. Start the app:  sudo systemctl start catalyst-api`);
  console.log(`To undo this restore:  npm run restore -- ${safety}`);
})().catch(err => fail(err.message));
