#!/bin/sh
# Nightly database dump (cron, docs/product/deploy.md): /srv/nzeta/backups/nzeta-YYYYMMDD-HHMM.dump,
# the last 14 days kept here; the owner's PC pulls them (pull-backups.ps1).
set -eu
dir=/srv/nzeta/backups
file="$dir/nzeta-$(date -u +%Y%m%d-%H%M).dump"
"$(dirname "$0")/dc" exec -T db pg_dump -U nzeta -d nzeta --format=custom >"$file.part"
mv "$file.part" "$file"
find "$dir" -name 'nzeta-*.dump' -mtime +14 -delete
echo "$(date -u +%FT%TZ) $file $(stat -c %s "$file") bytes"
