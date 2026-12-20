#!/bin/sh
set -eu

if [ "$(id -u)" -ne 0 ]; then
  echo "seed-bootstrap-admin.sh must run as root" >&2
  exit 1
fi

environment_file=/etc/redroid-cloud/api.env
credential_file=/root/redroid-cloud-initial-admin.txt
seed_script=/opt/redroid-cloud/current/apps/platform-api/dist/db/seed.js
node=/opt/redroid-cloud/runtime/node/bin/node

for required_file in "$environment_file" "$seed_script" "$node"; do
  if [ ! -f "$required_file" ]; then
    echo "required file is missing: $required_file" >&2
    exit 1
  fi
done

if [ -e "$credential_file" ]; then
  echo "refusing bootstrap seed: credential file already exists" >&2
  exit 1
fi

# The console address the credential file points the administrator at: the
# first allowed origin the API itself is configured with.
origin=$(sed -n 's/^REDROID_CLOUD_ALLOWED_ORIGINS=//p' "$environment_file" | tail -n 1 | cut -d, -f1)
case "$origin" in
  https://*) ;;
  *)
    echo "REDROID_CLOUD_ALLOWED_ORIGINS in $environment_file must start with https://" >&2
    exit 1
    ;;
esac

existing_users=$(runuser -u postgres -- psql \
  --dbname=redroid_cloud \
  --tuples-only \
  --no-align \
  --field-separator='|' \
  --command="SELECT count(*), count(*) FILTER (WHERE username IN ('admin', 'platform-admin')) FROM users")
case "$existing_users" in
  '0|0') ;;
  '1|1')
    runuser -u postgres -- psql \
      --dbname=redroid_cloud \
      --set=ON_ERROR_STOP=1 \
      --command="UPDATE users SET username = 'admin', email = 'admin@local.invalid', updated_at = now() WHERE username = 'platform-admin'; UPDATE web_sessions SET revoked_at = COALESCE(revoked_at, now()), revoke_reason = COALESCE(revoke_reason, 'development_admin_reset') WHERE user_id = (SELECT id FROM users WHERE username = 'admin');" \
      >/dev/null
    ;;
  *)
    echo "refusing bootstrap seed: expected an empty database or one development administrator" >&2
    exit 1
    ;;
esac

username='admin'
email=admin@local.invalid
password=$(openssl rand -hex 4)
seed_environment=
credential_temporary=
cleanup() {
  [ -z "$seed_environment" ] || rm -f "$seed_environment"
  [ -z "$credential_temporary" ] || rm -f "$credential_temporary"
}
trap cleanup EXIT HUP INT TERM
seed_environment=$(mktemp /etc/redroid-cloud/seed.env.XXXXXX)
credential_temporary=$(mktemp /root/redroid-cloud-initial-admin.txt.XXXXXX)

{
  printf 'REDROID_CLOUD_ADMIN_USERNAME=%s\n' "$username"
  printf 'REDROID_CLOUD_ADMIN_EMAIL=%s\n' "$email"
  printf 'REDROID_CLOUD_ADMIN_PASSWORD=%s\n' "$password"
} >"$seed_environment"
chown root:redroid-cloud-api "$seed_environment"
chmod 0640 "$seed_environment"

{
  printf 'username=%s\n' "$username"
  printf 'password=%s\n' "$password"
  printf 'origin=%s\n' "$origin"
  printf 'password_change_required=false\n'
} >"$credential_temporary"
chmod 0600 "$credential_temporary"

# shellcheck disable=SC2016 # expanded by the inner sh
runuser -u redroid-cloud-api -- sh -c '
  set -a
  . /etc/redroid-cloud/api.env
  . "$1"
  set +a
  cd /opt/redroid-cloud/current/apps/platform-api
  exec /opt/redroid-cloud/runtime/node/bin/node dist/db/seed.js
' sh "$seed_environment"

mv -f "$credential_temporary" "$credential_file"

cleanup
trap - EXIT HUP INT TERM
echo "Development administrator configured; temporary credential saved at $credential_file"
