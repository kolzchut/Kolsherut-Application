# Security

## Known findings in git history

Secret scanners that read the full history will flag the items below.
Each one was checked and is not usable. Do not report them again.

| Commit | Path | What a scanner sees | Status |
|---|---|---|---|
| `fda9a805178cfab2fbeeb45b3ef452e4e90dc487` (2026-02-22) | `ETL/new_backup/cronicle-backup.tar.gz` | A snapshot of `/opt/cronicle` from a dev instance: the `admin` user's bcrypt password hash, and `conf/ssl.key` | Checked 2026-12-06. The `admin` account does not exist on the dev, staging or prod Cronicle, and no current user's hash matches it. `ssl.key` is Cronicle's public sample key from `sample_conf/`. The file was removed from `main` in the same change that added this note; git history was not rewritten. See kolzchut/kz#701. |
