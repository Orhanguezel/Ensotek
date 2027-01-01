#!/usr/bin/env bash
# scripts/deploy.sh tarafından sunucuda çalıştırılır: dene | gecis <kök ve dört sitenin commit'i>
export LC_ALL=C
set -euo pipefail
export PATH="/usr/local/bin:$PATH"
readonly BASE=/var/www/Ensotek NEW=/var/www/Ensotek/.yeni OLD=/var/www/Ensotek/.onceki BACK=/var/www/Ensotek/.geri-alinan
# site|arka uç süreci|arka uç portu|ön yüz süreci|ön yüz portu|ön yüzde açılması gereken sayfa
APPS=("ensotek_de|ensotek-backend|8086|ensotek-frontend|3011|/en"
  "ensotek_com_tr|ensotek-com-tr-backend|8087|ensotek-com-tr-frontend|3021|/tr"
  "kompozit|kompozit-backend|8186|kompozit-frontend|3020|/tr"
  "kuhlturm|kuhlturm-backend|8089|kuhlturm-frontend|3025|/en")
REPOS=(. ensotek_de ensotek_com_tr kompozit kuhlturm)
ENDPOINTS=(products categories services custom_pages custom-pages references faqs sliders site_settings menu_items footer_sections library galleries reviews)
exec 9>/run/lock/ensotek-deploy.lock
flock -n 9 || { echo "Başka bir yayın sürüyor" >&2; exit 1; }
cd "$BASE"

code() { curl -s -o /dev/null -m "${2:-10}" -w '%{http_code}' "$1" || true; }
wait200() {
  local i
  for ((i = 0; i < 45; i++)); do [[ "$(code "$1" 20)" != 200 ]] || return 0; sleep 1; done
  echo "Yanıt yok: $1" >&2
  return 1
}

# Arka uçların .env'i ülke verisini bu bağlantılardan okur (configure-country-geoip.py); paketin yeri sürümle değişebilir.
link_geo() { # paketlerin kökü, site, bağlantı dizini
  local file dir data=""
  for dir in "$1/$2/backend/node_modules" "$1/node_modules"; do
    if [[ -f "$dir/geoip-lite/data/geoip-country.dat" ]]; then data="$dir/geoip-lite/data"; break; fi
  done
  [[ -n "$data" ]] || { echo "$2: ülke verisi pakette yok" >&2; return 1; }
  mkdir -p "$3"
  for file in geoip-country.dat geoip-country6.dat; do ln -sfn "$data/$file" "$3/$file"; done
}
link_live_geo() {
  local site
  for site in "${REPOS[@]:1}"; do link_geo "$BASE" "$site" "/var/lib/ensotek/geoip-country/$site"; done
}

# Yeni sürüm kendi bağımlılıklarıyla yan portta açılır, API yanıt kodları canlıyla karşılaştırılır.
trial=""
stop_trial() { [[ -z "$trial" ]] || kill "$trial" 2>/dev/null || true; trial=""; }
fail_trial() { stop_trial; echo "$1" >&2; tail -n 25 "$2" >&2; exit 1; }
dene() {
  (cd "$NEW" && nice -n 10 bun install --frozen-lockfile >"$NEW/kurulum.log" 2>&1) || fail_trial "Bağımlılıklar kurulamadı" "$NEW/kurulum.log"
  trap stop_trial EXIT
  local app site api web page path store live fresh
  for app in "${APPS[@]}"; do
    IFS='|' read -r site _ api _ web page <<<"$app"
    store="$site/frontend/.next/standalone/$site/frontend"
    if [[ -f "$store/.env.production" ]]; then cp -p "$store/.env.production" "$NEW/$store/"; fi
    if [[ -f "$site/frontend/.env.local" ]]; then cp -p "$site/frontend/.env.local" "$NEW/$site/frontend/"; fi
    ln -sfn "$BASE/$site/backend/.env" "$NEW/$site/backend/.env"

    link_geo "$NEW" "$site" "$NEW/$site/ulke-verisi"
    cd "$NEW/$site/backend"
    GEODATADIR="$NEW/$site/ulke-verisi" NODE_ENV=production HOST=127.0.0.1 PORT=$((api + 10000)) bun dist/index.js >"$NEW/$site.api.log" 2>&1 9>&- &
    trial=$!
    wait200 "http://127.0.0.1:$((api + 10000))/api/health" || fail_trial "$site: yeni API açılmadı" "$NEW/$site.api.log"
    for path in "${ENDPOINTS[@]}"; do
      live="$(code "http://127.0.0.1:$api/api/$path?limit=2")" fresh="$(code "http://127.0.0.1:$((api + 10000))/api/$path?limit=2")"
      [[ "$live" == "$fresh" || "$live" == 5* ]] || fail_trial "$site: /api/$path canlıda $live, yenide $fresh" "$NEW/$site.api.log"
    done
    stop_trial

    cd "$NEW/$site/frontend"
    local server=(".next/standalone/$site/frontend/server.js")
    [[ "$site" != ensotek_com_tr ]] || server=("$NEW/node_modules/next/dist/bin/next" start --port $((web + 10000)))
    NODE_ENV=production HOSTNAME=127.0.0.1 PORT=$((web + 10000)) node "${server[@]}" >"$NEW/$site.web.log" 2>&1 9>&- &
    trial=$!
    wait200 "http://127.0.0.1:$((web + 10000))$page" || fail_trial "$site: yeni site açılmadı" "$NEW/$site.web.log"
    stop_trial
    cd "$BASE"
    echo "· $site denendi"
  done
}

# Art arda düşen süreç PM2'de sıra beklerken "restart" onu bulamaz; o durumda durdurulup yeniden açılır.
restart_one() { pm2 restart "$1" >/dev/null 2>&1 || { pm2 stop "$1" >/dev/null 2>&1 || true; pm2 start "$1" >/dev/null; }; }

# "hepsi": geri dönüşte bir site açılmasa da ötekiler yeniden başlatılır.
restart_all() {
  local app site backend api frontend web page failed=0
  for app in "${APPS[@]}"; do
    IFS='|' read -r site backend api frontend web page <<<"$app"
    if restart_one "$backend" && wait200 "http://127.0.0.1:$api/api/health" &&
      restart_one "$frontend" && wait200 "http://127.0.0.1:$web$page"; then
      echo "· $site çalışıyor"
    else
      failed=1
      [[ "${1:-}" == hepsi ]] || break
      restart_one "$frontend" || true
    fi
  done
  return "$failed"
}

# Sürümle değişen, Git'te olmayan yollar: node_modules dizinleri, arka uç ve ön yüz çıktıları.
paths() {
  (cd "$1" && find . \( -name .next -o -path ./ERP -o -path './.[a-z]*' -o -name admin_panel \) -prune -o -name node_modules -prune -print)
  printf './%s/backend/dist\n' "${REPOS[@]:1}"
  printf './%s/frontend/.next\n' "${REPOS[@]:1}"
}

# Canlıdaki yol hedefe, kaynaktaki yol canlıya taşınır. Tamamlanan taşımalar kayda yazılır, geri dönüş yalnız onları çevirir.
swap() {
  local source="$1" target="$2" record="$3" path
  while read -r path; do
    mkdir -p "$target/$(dirname "$path")"
    if [[ -e "$path" ]]; then mv "$path" "$target/$path"; fi
    echo "$path" >>"$record"
    if [[ -e "$source/$path" ]]; then mv "$source/$path" "$path"; fi
  done
}

geri() {
  [[ -f "$OLD/surum" ]] || { echo "Önceki sürüm yok" >&2; exit 1; }
  local repo sha
  rm -rf -- /var/www/Ensotek/.geri-alinan
  mkdir "$BACK"
  while read -r repo sha; do git -C "$repo" reset -q --keep "$sha"; done <"$OLD/surum"
  touch "$OLD/tasinan"
  swap "$OLD" "$BACK" "$BACK/tasinan" <"$OLD/tasinan"
  link_live_geo
  restart_all hepsi || { echo "Önceki sürüm yanıt vermedi, hemen bakılmalı" >&2; exit 1; }
  cp "$OLD/surum" REVISION
  rm -rf -- /var/www/Ensotek/.geri-alinan /var/www/Ensotek/.onceki
  echo "Önceki sürüme dönüldü"
}

uygula() {
  local i app api web page
  for i in "${!REPOS[@]}"; do git -C "${REPOS[$i]}" merge -q --ff-only "${@:i+1:1}"; done
  swap "$NEW" "$OLD" "$OLD/tasinan" <"$OLD/yollar"
  link_live_geo
  restart_all
  sleep 5
  for app in "${APPS[@]}"; do
    IFS='|' read -r _ _ api _ web page <<<"$app"
    wait200 "http://127.0.0.1:$api/api/products?limit=2"
    wait200 "http://127.0.0.1:$web$page"
  done
}

gecis() {
  [[ $# -eq 5 && -d "$NEW/node_modules" ]] || { echo "Önce dene çalışmalı" >&2; exit 2; }
  local i site images served status
  for i in "${!REPOS[@]}"; do
    [[ -z "$(git -C "${REPOS[$i]}" status --porcelain --untracked-files=no)" ]] || { echo "${REPOS[$i]}: sunucuda elle değişiklik var" >&2; exit 1; }
    git -C "${REPOS[$i]}" fetch -q origin main
    git -C "${REPOS[$i]}" merge-base --is-ancestor HEAD "${@:i+1:1}"
  done
  # Açık sayfaların eski parçaları ve hazır görseller yeni sürümde de bulunur; Nginx statik dosyaları okuyabilir.
  for site in "${REPOS[@]:1}"; do
    rsync -a --ignore-existing "$site/frontend/.next/static/" "$NEW/$site/frontend/.next/static/"
    # Bağımsız paketle çalışan site parçaları kendi kopyasından sunar; eskiler orada da olmalı.
    served="$NEW/$site/frontend/.next/standalone/$site/frontend/.next/static"
    if [[ -d "$served" ]]; then rsync -a --ignore-existing "$NEW/$site/frontend/.next/static/" "$served/"; fi
    images="$site/frontend/.next/standalone/$site/frontend/.next/cache/images"
    [[ "$site" != ensotek_com_tr ]] || images="$site/frontend/.next/cache/images"
    if [[ -d "$images" ]]; then mkdir -p "$NEW/$images"; rsync -a "$images/" "$NEW/$images/"; fi
    chmod a+rx "$NEW/$site/frontend/.next"
    chmod -R a+rX "$NEW/$site/frontend/.next/static"
  done
  rm -rf -- /var/www/Ensotek/.onceki
  mkdir "$OLD"
  for i in "${!REPOS[@]}"; do echo "${REPOS[$i]} $(git -C "${REPOS[$i]}" rev-parse HEAD)"; done >"$OLD/surum"
  { paths "$BASE"; paths "$NEW"; } | sort -u >"$OLD/yollar"
  # Alt kabukta çalışır: ilk hatada durur, durumu aşağıda okunur.
  set +e
  (set -e; uygula "$@")
  status=$?
  set -e
  if [[ $status != 0 ]]; then echo "Geçiş başarısız, önceki sürüme dönülüyor" >&2; geri; exit 1; fi
  for i in "${!REPOS[@]}"; do echo "${REPOS[$i]} ${*:i+1:1}"; done >REVISION
  # Yalnız canlı sürüm kalır; eskisine o commit yeniden yayınlanarak dönülür (K-007).
  rm -rf -- /var/www/Ensotek/.yeni /var/www/Ensotek/.onceki
  echo "Yayınlandı"
}

case "${1:-}" in dene) dene ;; gecis) shift; gecis "$@" ;; *) echo "dene | gecis" >&2; exit 2 ;; esac
