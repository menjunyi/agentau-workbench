#!/bin/bash
set -Eeuo pipefail
: "${AGENTAU_PROJECT_WORKSPACE:?Render the trusted owner profile before running this provision template}"
: "${AGENTAU_PROJECT_RUNTIME_DATA:?Render the trusted owner profile before running this provision template}"
: "${AGENTAU_PROJECT_CONTROL_ROOT:?Render the trusted owner profile before running this provision template}"
: "${AGENTAU_PROJECT_MARKER:?Render the trusted owner profile before running this provision template}"
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
export DEBIAN_FRONTEND=noninteractive
umask 077

test "$(id -u)" = 0
test "$(id -u agentau)" = 501
AGENTAU_PROVISION_PREFLIGHT=$(trusted_project_paths preflight)
rm -f /etc/agentau-isolation-ready
install -d -m 0700 /var/lib/agentau-maintenance

# Keep non-root services (including the DNS stub) from proxying external traffic.
# This route remains in place after installation. Loopback uses the local table.
for family in -4 -6; do
  if ! ip "$family" rule show | grep -Eq '^10001:.*not.*uidrange 0-0.*prohibit'; then
    ip "$family" rule add not priority 10001 uidrange 0-0 prohibit
  fi
done
passwd -l agentau
gpasswd -d agentau sudo 2>/dev/null || true
gpasswd -d agentau admin 2>/dev/null || true
printf 'agentau ALL=(ALL:ALL) !ALL\n' > /etc/sudoers.d/99-agentau-deny
chmod 0440 /etc/sudoers.d/99-agentau-deny
rm -f /home/agentau/password

cat > /usr/local/sbin/agentau-maintenance-restore <<'RESTORE'
#!/bin/bash
set -eu
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
# These files and this program are root-owned; no guest-controlled path is used.
result=0
if command -v nft >/dev/null && test -f /etc/nftables.conf; then
  nft -f /etc/nftables.conf || result=1
fi
if test -e /var/lib/agentau-maintenance/resolv.conf.original || test -L /var/lib/agentau-maintenance/resolv.conf.original; then
  cp -a --no-dereference /var/lib/agentau-maintenance/resolv.conf.original /etc/resolv.conf.agentau-restore
  mv -Tf /etc/resolv.conf.agentau-restore /etc/resolv.conf
  rm -f /var/lib/agentau-maintenance/resolv.conf.original
fi
exit "$result"
RESTORE
chmod 0700 /usr/local/sbin/agentau-maintenance-restore
cleanup() {
  local result=$?
  trap - EXIT HUP INT TERM
  /usr/local/sbin/agentau-maintenance-restore || result=1
  systemctl stop agentau-maintenance-rollback.timer 2>/dev/null || true
  if test "$result" != 0; then rm -f /etc/agentau-isolation-ready; fi
  exit "$result"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
/usr/local/sbin/agentau-maintenance-restore

# Avoid opening the system resolver service for the non-root runner.
test -s /run/systemd/resolve/resolv.conf
cp -a --no-dereference /etc/resolv.conf /var/lib/agentau-maintenance/resolv.conf.original
ln -s /run/systemd/resolve/resolv.conf /etc/resolv.conf.agentau-maintenance
mv -Tf /etc/resolv.conf.agentau-maintenance /etc/resolv.conf

apt_options=(-o APT::Sandbox::User=root -o Acquire::Retries=2 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 -o DPkg::Lock::Timeout=30)

# A new cloud image needs nft before the port rules can be installed. No model
# process can run without the readiness marker; the UID route guard is already on.
if ! command -v nft >/dev/null; then
  timeout --kill-after=10s 180s apt-get "${apt_options[@]}" update
  timeout --kill-after=10s 180s apt-get "${apt_options[@]}" install --no-install-recommends --yes nftables
fi
cat > /etc/nftables.conf <<'NFT'
flush ruleset
table inet agentau {
  set maintenance_tcp {
    type inet_service
    flags timeout
    timeout 15m
  }
  set maintenance_udp {
    type inet_service
    flags timeout
    timeout 15m
  }
  chain output {
    type filter hook output priority 0; policy drop;
    oifname "lo" tcp dport { @AGENTAU_GATEWAY_GUEST_PORT@, @AGENTAU_PREVIEW_GUEST_PORT@ } accept
    meta skuid 0 tcp dport @maintenance_tcp accept
    meta skuid 0 udp dport @maintenance_udp accept
    # Expiry must also block an already established maintenance download.
    meta skuid 0 tcp dport { 53, 80, 443 } drop
    meta skuid 0 udp dport 53 drop
    ct state established,related accept
    meta skuid 0 udp dport { 67, 68 } accept
  }
  chain input {
    type filter hook input priority 0; policy drop;
    ct state established,related accept
    iifname "lo" tcp dport { @AGENTAU_GATEWAY_GUEST_PORT@, @AGENTAU_PREVIEW_GUEST_PORT@ } accept
    tcp dport 22 accept
    udp dport { 67, 68 } accept
  }
  chain forward {
    type filter hook forward priority 0; policy drop;
  }
}
NFT
chmod 0600 /etc/nftables.conf
systemctl enable nftables
nft -c -f /etc/nftables.conf
nft -f /etc/nftables.conf

packages=(nodejs npm rsync nftables curl ca-certificates git python3 ffmpeg poppler-utils unzip zip fontconfig fonts-noto-cjk python3-docx python3-pypdf python3-pil python3-reportlab)
missing=()
for package in "${packages[@]}"; do
  if test "$(dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null || true)" != installed; then
    missing+=("$package")
  fi
done
if test "${#missing[@]}" -gt 0; then
  systemctl stop agentau-maintenance-rollback.timer agentau-maintenance-rollback.service 2>/dev/null || true
  systemctl reset-failed agentau-maintenance-rollback.service 2>/dev/null || true
  systemd-run --quiet --unit=agentau-maintenance-rollback --on-active=15min --timer-property=AccuracySec=1s /usr/local/sbin/agentau-maintenance-restore
  systemctl is-active --quiet agentau-maintenance-rollback.timer
  nft add element inet agentau maintenance_tcp '{ 53 timeout 15m, 80 timeout 15m, 443 timeout 15m }'
  nft add element inet agentau maintenance_udp '{ 53 timeout 15m }'
  timeout --kill-after=10s 180s apt-get "${apt_options[@]}" update
  timeout --kill-after=10s 600s apt-get "${apt_options[@]}" install --no-install-recommends --yes "${missing[@]}"
fi
/usr/local/sbin/agentau-maintenance-restore

command -v node >/dev/null
command -v npm >/dev/null
command -v rsync >/dev/null
command -v ffmpeg >/dev/null
command -v ffprobe >/dev/null
command -v pdftotext >/dev/null
command -v pdftoppm >/dev/null
command -v zip >/dev/null
command -v unzip >/dev/null
python3 - <<'PY'
import docx, pypdf, PIL, reportlab
PY
fc-match 'Noto Sans CJK SC:lang=zh-cn' | grep -qi noto
test ! -e /home/agentau/password
AGENTAU_PROVISION_PREPARED=$(trusted_project_paths prepare --receipt-json "$AGENTAU_PROVISION_PREFLIGHT")
install -d -m 0755 /var/lib/agentau
dpkg-query -W -f='${Package}\t${Version}\n' "${packages[@]}" > /var/lib/agentau/local-tools.tsv
chmod 0444 /var/lib/agentau/local-tools.tsv
trusted_project_paths commit --receipt-json "$AGENTAU_PROVISION_PREPARED" >/dev/null
printf 'Dedicated AgentAU VM: zero host mounts, non-sudo runner, fixed loopback gateway, local document/media tools.\n' > /etc/agentau-isolation-ready
chmod 0444 /etc/agentau-isolation-ready
