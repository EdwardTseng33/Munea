#!/bin/bash
# 沐寧 · 自架視訊中繼站（coturn）開機安裝腳本（GCP VM startup · 2026-07-10 Edward 選 B）
# 用途：手機行動網路連「會動的臉」要靠中繼站轉接；免費公用的不穩→自架一台可靠的。
set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y coturn

# 取這台機器的對外 IP（中繼站要對外宣告用）
EXTIP=$(curl -s -H "Metadata-Flavor: Google" "http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip")
INTIP=$(curl -s -H "Metadata-Flavor: Google" "http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/ip")

# 帳密不寫在程式庫（2026-12-02 資安檢測 F1）：開機時從這台機器的中繼資料讀。
# 建機或重開前先設：gcloud compute instances add-metadata munea-turn --metadata turn-user=…,turn-credential=…
# 舊的那組帳密曾經公開在程式庫，不能再用。
MD="http://metadata.google.internal/computeMetadata/v1/instance/attributes"
TURN_USER=$(curl -sf -H "Metadata-Flavor: Google" "$MD/turn-user" || true)
TURN_CREDENTIAL=$(curl -sf -H "Metadata-Flavor: Google" "$MD/turn-credential" || true)
if [ -z "$TURN_USER" ] || [ -z "$TURN_CREDENTIAL" ]; then
  echo "turn-user / turn-credential metadata missing; coturn not started" > /var/log/munea-turn-boot.log
  exit 1
fi

cat > /etc/turnserver.conf <<EOF
listening-port=3478
fingerprint
lt-cred-mech
user=${TURN_USER}:${TURN_CREDENTIAL}
realm=munea.turn
# GCE uses one-to-one NAT: advertise the public address while binding relay sockets locally.
external-ip=${EXTIP}/${INTIP}
relay-ip=${INTIP}
min-port=49152
max-port=65535
no-cli
no-tlsv1
no-tlsv1_1
# 只轉接、不當開放 proxy（防被拿去打別人）
no-multicast-peers
denied-peer-ip=0.0.0.0-0.255.255.255
denied-peer-ip=10.0.0.0-10.255.255.255
denied-peer-ip=192.168.0.0-192.168.255.255
# Allow relay-to-relay traffic on this TURN host while keeping other private peers denied.
allowed-peer-ip=${INTIP}
EOF

# 允許服務啟動
echo "TURNSERVER_ENABLED=1" > /etc/default/coturn
systemctl enable coturn
systemctl restart coturn
echo "coturn started, external-ip=${EXTIP}, internal-ip=${INTIP}" > /var/log/munea-turn-boot.log
