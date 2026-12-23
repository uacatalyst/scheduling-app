# Recovering CATalyst Scheduling

What to do when something breaks. Written to be followed literally, at a
terminal, on a bad day. Commands run on the server (Exosphere → `catalyst-scheduling`
→ **Web Shell**, or `ssh exouser@149.165.155.189`) unless they say otherwise.

| What broke | Fixes itself? | Go to |
|---|---|---|
| The app crashed | Yes — restarts within 5 seconds | — |
| The server rebooted | Yes — app and nginx start on boot | — |
| MongoDB Atlas is down | Yes, when Atlas is back | Check status.mongodb.com and wait |
| The site is down and the server is paused | No | [Server paused](#server-paused) |
| Data was deleted or broken | No | [Restore a backup](#restore-a-backup) |
| The server is gone | No | [Server deleted](#server-deleted) |
| The Atlas database is gone | No | [Atlas database lost](#atlas-database-lost) |

UptimeRobot emails when the site or `/api/health` goes down. If only
`/api/health` is down, the app can't reach MongoDB.

---

## Where the backups are

Taken nightly at 2 AM Arizona time (cron, 09:00 UTC), copied at 2:15.

| Where | Keeps |
|---|---|
| `/srv/backups/` | Last 60 days |
| `/media/volume/catalystSchedulingBackups/` | Everything (a Jetstream volume — survives the server) |

Filenames are UTC timestamps: `catalyst-2026-12-22T09-00-01Z.archive.gz`.

---

## Server paused

Exosphere → **TRA220030** → **Instances** → `catalyst-scheduling` → **Actions → Unpause**
(or **Resume** / **Unshelve**, whichever it offers). Give it a couple of minutes,
then load the site. Nothing else is needed.

---

## Restore a backup

Replaces **all** the data with the backup's. Anything saved since that backup
is lost, so pick the newest one from *before* the problem started.

**1. Stop the app**, so nobody saves on top of the damage:

```bash
sudo systemctl stop catalyst-api
```

**2. Pick a backup:**

```bash
ls -lt /srv/backups/*.gz | head            # last 60 days
ls -lt /media/volume/catalystSchedulingBackups/*.gz | head   # older ones too
```

**3. Optional — look inside it first.** Restores it into a scratch database,
compares counts with live, and deletes the scratch copy. Changes nothing:

```bash
cd /srv/catalyst/scheduling-app/src/backend
node verifyBackup.js /srv/backups/catalyst-<STAMP>.archive.gz
```

**4. Restore:**

```bash
cd /srv/catalyst/scheduling-app/src/backend
npm run restore -- /srv/backups/catalyst-<STAMP>.archive.gz
```

It shows the live counts, asks you to type `yes`, saves the current data as a
`pre-restore-…` file next to the backup, restores, and shows before and after.
If you restored the wrong one, run the command it prints to undo.

**5. Start the app:**

```bash
sudo systemctl start catalyst-api
curl -s https://catalyst-scheduling.tra220030.projects.jetstream-cloud.org/api/health
```

Expect `{"status":"ok"}`. Load the site and check the schedule looks right.

**Two things that look wrong but aren't:**

- **Notifications older than 90 days vanish** within a minute of an old
  restore. They expire by design; schedules and requests are unaffected.
- **Adding a new staff member fails with a duplicate key error** — rare. The
  id counter in the backup is behind. Run `node verifyBackup.js <same file>`;
  if it says `BROKEN`, see the fix at the bottom of this page.

---

## Server deleted

Nothing on the server is irreplaceable *if* the `.env` file is saved
somewhere safe (see the last section). The code is on GitHub, the data is in
Atlas, and the backups are on the volume.

1. Build a new server by following [DEPLOY.md](DEPLOY.md) from the top.
   - For step 4, put the saved `.env` in place instead of writing a new one.
   - In Atlas → **Network Access**, add the **new** server's IP address.
2. Attach the `catalystSchedulingBackups` volume to the new server (Exosphere →
   the volume → **Attach**). The backups are on it.
3. Put the backup jobs back. Install the tools first:

   ```bash
   wget https://fastdl.mongodb.org/tools/db/mongodb-database-tools-ubuntu2204-x86_64-100.17.0.deb
   sudo dpkg -i mongodb-database-tools-*.deb
   sudo mkdir -p /srv/backups && sudo chown exouser:exouser /srv/backups
   cp /media/volume/catalystSchedulingBackups/catalyst-*.archive.gz /srv/backups/
   ```

   Then `crontab -e` and add both lines:

   ```
   0 9 * * * cd /srv/catalyst/scheduling-app/src/backend && BACKUP_DIR=/srv/backups /usr/bin/node backup.js >> /srv/backups/cron.log 2>&1
   15 9 * * * (mountpoint -q /media/volume/catalystSchedulingBackups && rsync -a /srv/backups/ /media/volume/catalystSchedulingBackups/) >> /srv/backups/cron.log 2>&1 || echo "volume copy FAILED" >> /srv/backups/cron.log
   ```

4. If the hostname changed: update `CORS_ORIGIN` in `.env`, rebuild the
   frontend, and point the UptimeRobot monitors at the new address.

---

## Atlas database lost

1. In Atlas, create a cluster (or use the one that's there), and under
   **Network Access** add the server's IP.
2. Put its connection string in `/srv/catalyst/scheduling-app/src/backend/.env`
   as `MONGODB_URI`. Keep the database name the backups use — the end of the
   string should be `.mongodb.net/test` or `.mongodb.net/` with nothing after.
3. Follow [Restore a backup](#restore-a-backup) from step 1 with the newest file.

---

## Keep a copy of `.env`

`/srv/catalyst/scheduling-app/src/backend/.env` holds the database password,
the login signing key and the Slack tokens. **It is not backed up anywhere.**
Keep a copy in a password manager. Never in git, and never in the backup folder.

```bash
cat /srv/catalyst/scheduling-app/src/backend/.env
```

---

## Fixing a broken id counter

Only if `verifyBackup.js` reports `BROKEN` after a restore. With the app stopped:

```bash
cd /srv/catalyst/scheduling-app/src/backend
node -e "
require('dotenv').config(); const m=require('mongoose');
(async()=>{ await m.connect(process.env.MONGODB_URI); const db=m.connection.db;
  for (const [k,c] of [['Staff','staffs'],['Event','events']]) {
    const top=await db.collection(c).find().sort({_id:-1}).limit(1).toArray();
    await db.collection('counters').updateOne({_id:k},{\$max:{seq:top[0]?._id??0}},{upsert:true});
  } console.log('counters fixed'); process.exit(0); })();
"
```
