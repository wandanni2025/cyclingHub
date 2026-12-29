#!/usr/bin/env bash
set -euo pipefail

HOST="${CVM_HOST:-root@118.195.146.58}"
KEY="${CVM_KEY:-$HOME/.ssh/id_ed25519}"

cd "$(dirname "$0")/.."
npm run test:engines
npm run build

COPYFILE_DISABLE=1 tar -czf - dist dist-server public/data scripts/analytics-report.mjs | ssh -i "$KEY" "$HOST" '
  set -euo pipefail
  mkdir -p /opt/cycling-hub/dist/assets /var/lib/cycling-hub /etc/cycling-hub
  # Preserve previous hashed assets under /opt/cycling-hub/dist/assets for 3 days
  # so already-open browser tabs never hit stale-chunk 404s during deployments.
  rm -rf /opt/cycling-hub/dist-server /opt/cycling-hub/dist/data/chunks /opt/cycling-hub/public/data/chunks /opt/cycling-hub/._*
  tar -xzf - -C /opt/cycling-hub
  find /opt/cycling-hub/dist/assets -type f -mtime +3 -delete || true
  systemctl restart cycling-hub
  sleep 1
  curl -fsSL http://127.0.0.1:3480/api/health && echo ""
'
echo "Deployed cleanly to /opt/cycling-hub (https://hub.cycline.top)"
