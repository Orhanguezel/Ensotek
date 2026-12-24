#!/usr/bin/env bash
# Dört web sitesini (ensotek_de, ensotek_com_tr, kompozit, kuhlturm) GitHub main'inden birlikte yayınlar.
# Ortak paketler ve bağımlılıklar paylaşıldığı için dördü tek sürümdür. Derleme işçi bilgisayarda yapılır.
#   DEPLOY_SERVER=<ssh adı> scripts/deploy.sh                 derler, sunucuda dener, geçer; sorun olursa kendisi geri döner
#   DEPLOY_SERVER=<ssh adı> scripts/deploy.sh --yalniz-dene   derler ve yeni sürümü sunucuda yan portta dener, canlı değişmez
#   DEPLOY_SERVER=<ssh adı> scripts/deploy.sh --geri          bir önceki sürüme döner
# Yönetim ERP'dedir, site panelleri yayınlanmaz. Şema ve içerik verisi yayının parçası değildir.
export LC_ALL=C
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SERVER="${DEPLOY_SERVER:?DEPLOY_SERVER gerekli (ssh adı)}"
BASE=/var/www/Ensotek
SITES=(ensotek_de ensotek_com_tr kompozit kuhlturm)
WORKER="$ROOT/../lola-ajan-ofisi/ops/isci-is.mjs"
MODE="${1:-yayin}"
case "$MODE" in yayin|--yalniz-dene|--geri) ;; *) echo "Bilinmeyen seçenek: $MODE" >&2; exit 2 ;; esac
[[ "$SERVER" =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || { echo "Geçersiz sunucu adı" >&2; exit 2; }
remote() { ssh -o BatchMode=yes -o ServerAliveInterval=30 "$SERVER" "bash -s -- $*" < "$ROOT/scripts/vps-deploy.sh"; }
gate() { "$ROOT/../calisma-plani/yayin-kapisi" "${LOLA_ARAC:?LOLA_ARAC gerekli}" "$SERVER" >/dev/null; }

gate
if [[ "$MODE" == --geri ]]; then remote geri; exit; fi

# Yalnız temiz ve GitHub ile aynı main yayınlanır (K-004).
revisions=()
for repo in . "${SITES[@]}"; do
  # Yayına giren yollar; dışındaki kayıtsız değişiklik pakete giremez.
  paths=(backend frontend admin_panel/package.json)
  [[ "$repo" != . ]] || paths=(package.json bun.lock packages scripts)
  git -C "$ROOT/$repo" fetch -q origin main
  sha="$(git -C "$ROOT/$repo" rev-parse HEAD)"
  [[ "$sha" == "$(git -C "$ROOT/$repo" rev-parse origin/main)" && -z "$(git -C "$ROOT/$repo" status --porcelain --untracked-files=no -- "${paths[@]}")" ]] ||
    { echo "$repo: yalnız temiz ve GitHub ile aynı main yayınlanır" >&2; exit 1; }
  revisions+=("$sha")
done

work="$(mktemp -d "$HOME/tmp/ensotek-yayin.XXXXXX")"
trap 'rm -rf -- "${work:?}"' EXIT
git init -q "$work"
git -C "$work" remote add origin ensotek-sites.git
git -C "$ROOT" archive HEAD package.json bun.lock packages scripts | tar -x -C "$work"
# Kökün .gitignore'u ayrı depo olan siteleri dışlar; işçiye gidecek kaynakta yalnız derleme çıktıları dışlanır.
printf '%s\n' node_modules/ .next/ dist/ > "$work/.gitignore"
for site in "${SITES[@]}"; do
  mkdir "$work/$site"
  # Panelin yalnız paket kaydı gider: kök kilit onu çalışma alanı sayar.
  git -C "$ROOT/$site" archive HEAD backend frontend admin_panel/package.json | tar -x -C "$work/$site"
done

echo "==> Derleme"
# Site ayarı sunucudaki dosyadan okunur; derleme sayfaları canlı API'nin herkese açık adresinden doldurur.
frontend() {
  (cd "$work" && "$WORKER" --sunucu "$SERVER" --sunucu-ayari "$BASE/$1/frontend/$2" --genel "$3=$4" --getir "$1/frontend/.next" -- \
    "bash scripts/build-checklist-production.sh $1 && rm -rf $1/frontend/.next/cache")
}
backends() {
  local args=() site
  for site in "${SITES[@]}"; do args+=(--getir "$site/backend/dist"); done
  (cd "$work" && "$WORKER" "${args[@]}" -- "set -e; for s in ${SITES[*]}; do (cd \$s/backend && bun run build); done")
}
jobs=()
backends & jobs+=($!)
frontend ensotek_de .env.production 8086 https://ensotek.de & jobs+=($!)
frontend ensotek_com_tr .env.local 8087 https://www.ensotek.com.tr & jobs+=($!)
frontend kompozit .next/standalone/kompozit/frontend/.env.production 8186 https://www.karbonkompozit.com.tr & jobs+=($!)
frontend kuhlturm .env.production 8089 https://www.kuhlturm.com & jobs+=($!)
failed=0
for job in "${jobs[@]}"; do wait "$job" || failed=1; done
[[ "$failed" == 0 ]] || { echo "Derleme başarısız, canlı değişmedi" >&2; exit 1; }

echo "==> Aktarım ve deneme"
gate
rsync -a --delete --include='/*/frontend/.next/***' --exclude=node_modules/ -e 'ssh -o BatchMode=yes' \
  "$work/package.json" "$work/bun.lock" "$work/packages" "${SITES[@]/#/$work/}" "$SERVER:$BASE/.yeni/"
remote dene
if [[ "$MODE" == --yalniz-dene ]]; then echo "Yalnız denendi, canlı değişmedi"; exit 0; fi

echo "==> Geçiş"
gate
remote gecis "${revisions[@]}"
