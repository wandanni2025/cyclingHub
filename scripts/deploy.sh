#!/usr/bin/env bash
set -euo pipefail

HOST="${CVM_HOST:-root@118.195.146.58}"
KEY="${CVM_KEY:-$HOME/.ssh/id_ed25519}"

cd "$(dirname "$0")/.."
npm run test:engines
npm run build

COPYFILE_DISABLE=1 tar -czf - dist dist-server public/data | ssh -i "$KEY" "$HOST" '
  set -euo pipefail
  mkdir -p /opt/cycling-hub /var/lib/cycling-hub /etc/cycling-hub
  rm -rf /opt/cycling-hub/dist /opt/cycling-hub/dist-server /opt/cycling-hub/._*
  tar -xzf - -C /opt/cycling-hub
  systemctl restart cycling-hub
  sleep 1
  curl -fsSL http://127.0.0.1:3480/api/health && echo ""
'
echo "Deployed cleanly to /opt/cycling-hub (https://hub.cycline.top)"
