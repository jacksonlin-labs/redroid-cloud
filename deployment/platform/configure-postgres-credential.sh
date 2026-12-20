#!/bin/sh
set -eu

if [ "$(id -u)" -ne 0 ]; then
  echo "configure-postgres-credential.sh must run as root" >&2
  exit 1
fi

environment_file=/etc/redroid-cloud/api.env
if [ ! -f "$environment_file" ]; then
  echo "$environment_file is required" >&2
  exit 1
fi

password=$(openssl rand -hex 32)
temporary_file=$(mktemp /etc/redroid-cloud/api.env.XXXXXX)
trap 'rm -f "$temporary_file"' EXIT HUP INT TERM

printf 'ALTER ROLE "redroid-cloud-api" PASSWORD '\''%s'\'';\n' "$password" |
  runuser -u postgres -- psql --dbname=postgres --set=ON_ERROR_STOP=1 >/dev/null

{
  printf 'DATABASE_URL=postgresql://redroid-cloud-api:%s@127.0.0.1:5432/redroid_cloud\n' "$password"
  grep -v '^DATABASE_URL=' "$environment_file"
} >"$temporary_file"

chown root:redroid-cloud-api "$temporary_file"
chmod 0640 "$temporary_file"
mv -f "$temporary_file" "$environment_file"
trap - EXIT HUP INT TERM

echo "Platform PostgreSQL SCRAM credential rotated and environment updated."
