#!/usr/bin/env bash
# Sunucudaki nginx'in açık dosya ve bağlantı sınırını ayarlar; tekrar çalıştırmak aynı sonucu verir.
#   DEPLOY_SERVER=<ssh adı> scripts/nginx-sinirlari.sh           uygular, sınar, kesintisiz yeniler
#   DEPLOY_SERVER=<ssh adı> scripts/nginx-sinirlari.sh dogrula   yalnız karşılaştırır, fark varsa 1 döner
# Aktarılan her bağlantı iki dosya, önbellekten okunan yanıt bir dosya daha açar: dosya sınırı bağlantının dört katıdır.
export LC_ALL=C
set -euo pipefail
SERVER="${DEPLOY_SERVER:?DEPLOY_SERVER gerekli (ssh adı)}"
MODE="${1:-uygula}"
case "$MODE" in uygula|dogrula) ;; *) echo "Bilinmeyen seçenek: $MODE" >&2; exit 2 ;; esac
[[ "$SERVER" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || { echo "Geçersiz sunucu adı" >&2; exit 2; }
if [[ "$MODE" == uygula ]]; then
  "$(dirname "$0")/../../calisma-plani/yayin-kapisi" "${LOLA_ARAC:?LOLA_ARAC gerekli}" "$SERVER" >/dev/null
fi

ssh -o BatchMode=yes "$SERVER" "bash -s -- $MODE" <<'REMOTE'
export LC_ALL=C
set -euo pipefail
readonly CONF=/etc/nginx/nginx.conf CONNECTIONS=4096 FILES=16384
new="$(mktemp /etc/nginx/.nginx.conf.XXXXXX)"; old="$(mktemp)"
trap 'rm -f "$new" "$old"' EXIT
awk -v c="$CONNECTIONS" -v f="$FILES" '
  /^[ \t]*worker_rlimit_nofile[ \t]/ { next }
  /^[ \t]*worker_connections[ \t]/ { sub(/worker_connections[ \t]+[0-9]+/, "worker_connections " c); connections++ }
  { print }
  /^[ \t]*worker_processes[ \t]/ { print "worker_rlimit_nofile " f ";"; processes++ }
  END { exit !(connections == 1 && processes == 1) }' "$CONF" > "$new" || { echo "nginx.conf beklenen düzende değil" >&2; exit 1; }

workers_ok() {
  local pid pids
  pids="$(pgrep -P "$(cat /run/nginx.pid)" -f 'nginx: worker process$')" || return 1
  for pid in $pids; do [[ "$(awk '/Max open files/{print $4}' "/proc/$pid/limits")" == "$FILES" ]] || return 1; done
}
if cmp -s "$new" "$CONF" && workers_ok; then echo "nginx sınırları doğru: $FILES dosya, $CONNECTIONS bağlantı"; exit 0; fi
[[ "$1" == uygula ]] || { echo "nginx sınırları farklı" >&2; diff "$CONF" "$new" >&2 || true; exit 1; }

cat "$CONF" > "$old"
chmod --reference="$CONF" "$new"; chown --reference="$CONF" "$new"; mv "$new" "$CONF"
if ! nginx -t -q; then cat "$old" > "$CONF"; echo "Yeni ayar geçersiz, eskisi geri kondu" >&2; exit 1; fi
systemctl reload nginx
for _ in $(seq 20); do if workers_ok; then echo "Uygulandı: $FILES dosya, $CONNECTIONS bağlantı"; exit 0; fi; sleep 0.5; done
echo "nginx yenilendi ama işçiler yeni sınırla açılmadı" >&2; exit 1
REMOTE
