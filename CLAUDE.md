# CLAUDE.md — Ensotek

## Proje Özeti

Ensotek, soğutma kulesi çözümleri için geliştirilen bir B2B platform ailesidir. Workspace **poly-repo** modelindedir: her site kendi git reposu ve kendi veritabanı ile çalışır; ortak kod `packages/` altında durur.

## Workspace Haritası

- `packages/` — ortak paketler: `shared-backend`, `shared-config`, `shared-types`, `shared-ui`, `core` (root `Ensotek` reposunda)
- `ensotek_de/` — ensotek.de — `frontend` + `backend` + `admin_panel` — repo: `Orhanguezel/ensotek_de`
- `ensotek_com_tr/` — ensotek.com.tr — `frontend` + `backend` + `admin_panel` — repo: `Orhanguezel/ensotek_com_tr`
- `kompozit/` — karbonkompozit.com.tr — `frontend` + `backend` + `admin_panel` — repo: `Orhanguezel/kompozit`
- `kuhlturm/` — kuhlturm.com — `frontend` + `backend` + `admin_panel` — repo: `Orhanguezel/kuhlturm`
- `ensotek_com/` — ensotek.com — planlanıyor
- `docs/` — workspace dökümantasyonu, planlar, görseller
- `ERP/` — **Ensotek ERP** — su soğutma kulesi üretim yönetim sistemi. **Kendi git
  reposu** (`Orhanguezel/ensotek-erp`), kendi `project.portfolio.json` manifesti, kendi
  veritabanı. Durum: teklif verildi (ERP-2026-001 · 24 bölüm · 3 faz · 4 ay), kod
  geliştirme başlamadı. Bkz. [ERP/README.md](ERP/README.md)

Her site projesi ve `ERP/` kendi git reposudur ve **kendi veritabanına** sahiptir. Eski flat yapı (`backend/`, `de_frontend/`, `admin_panel/`, `kuhlturm-frontend/`) kaldırıldı. Root `Ensotek` reposu yalnızca `packages/` + meta dosyaları izler; nested proje repoları `.gitignore` ile hariç tutulur.

## Çalışma Kuralları

- README, `CLAUDE.md` ve `project.portfolio.json` birbiriyle uyumlu tutulur — her projenin kendi kopyaları vardır, ayrıca workspace kökünde de bulunur.
- Stack / domain / servis kapsamında değişiklik varsa önce repo içinden teyit et.
- Çalıştırma komutları `package.json` scriptleri esas alınarak yazılır.
- **Yerel ve canlı server aynı klasör yapısını korur.**

## Server / Deploy

- **VPS:** `ssh vps-Ensotek` (187.124.8.172, Hostinger, Ubuntu)
- **Kök dizin:** `/var/www/Ensotek`
- **Hedef dizin yapısı** (yerel ile birebir aynı):
  - `/var/www/Ensotek/ensotek_de/{frontend,backend}` — PM2: `ensotek-frontend` (3011), `ensotek-backend` (8086)
  - `/var/www/Ensotek/ensotek_com_tr/{frontend,backend}` — PM2: `ensotek-com-tr-frontend` / `-backend`
  - `/var/www/Ensotek/kompozit/{frontend,backend}` — PM2: `kompozit-frontend` (3020) / `-backend`
  - `/var/www/Ensotek/kuhlturm/{frontend,backend}` — PM2: `kuhlturm-frontend` / `-backend`
  - `/var/www/Ensotek/packages/` — ortak paketler
- **Domainler:** ensotek.de, ensotek.com.tr, karbonkompozit.com.tr, kuhlturm.com (nginx reverse proxy)
- **Yayın:** `DEPLOY_SERVER=vps-Ensotek scripts/deploy.sh`, dört siteyi GitHub `main`'inden birlikte yayınlar. Derleme işçi bilgisayarda yapılır, yeni sürüm sunucuda yan portta denenir, sorun olursa betik önceki sürüme döner. `--yalniz-dene` canlıya dokunmaz. Sunucuda yalnız canlı sürüm kalır; eskisine o commit yeniden yayınlanarak dönülür (K-007).
- **Yönetim:** ERP'den yapılır. `admin_panel` kodu yalnız depoda durur, sunucuya gitmez.

> **10 Eylül 2026:** Dört web projesinin canlı dizinleri poly-repo yapıdadır. Kühlturm API 8089, admin 3023, frontend 3025; bağımsız DB `kuhlturm_live`. Eski flat migration uyarısı geçersizdir. Ayrıntı: `kuhlturm/docs/runtime-isolation-2026-09-10.md`. ERP kapsamı bu web denetiminde yeniden doğrulanmamıştır.

## DB Schema Kuralı

- `ALTER TABLE` lokalde kullanılmaz. İlgili `src/db/seed/sql/0XX_*_schema.sql` dosyası güncellenir, `bun run build && bun run db:seed:*:fresh` ile DB sıfırdan kurulur.

## Portfolio Metadata Kuralı

- Her proje kökünde `project.portfolio.json` zorunludur (ayrıca workspace kökünde de bulunur).
- B2B özeti, stack, servisler veya domain bilgisi değişirse önce bu dosya güncellenir.
- Portfolio seedleri bu metadata dosyasına bağlıdır; metadata güncellenmeden iş tamamlanmış sayılmaz.

## MARKA KURALI — GORUNEN TARAF KODDAN GELMEZ

**Kullanici talimati (2026-08-19): "Bu projeyi Ensotek icin yapsam da, seed
dosyalarini baska bir firma icin olusturdugumda gorunen taraf tamamen baska bir
markaya donusmeli. Bunu en temel kural olarak yap ve denetlemeye basla."**

Sirada bekleyen projeler var. Bu bir kozmetik tercih degil, **teslim edilebilirlik
kurali**: koda gomulu tek bir marka adi, yeni musterinin ekraninda BASKA bir
firmanin adinin gorunmesi demektir.

### Kural

Musteri markasi — firma adi, urun adi, slogan, logo, alan adi — **kodda yazmaz.**
Uc kaynaktan gelir:

| Kaynak | Ne icin |
| --- | --- |
| `tenants.branding` | Kiraciya ozel ad, alt baslik, logo |
| `site_settings` | Kurulum geneli baslik, aciklama, logo |
| `NEXT_PUBLIC_APP_NAME` / `APP_NAME` (.env) | Dagitim ortaminin adi |

Kodda yalniz **notr bir yedek** bulunur (`ERP`, `Destek` gibi). Marka hicbir
yerden gelmese bile ekranda baska bir firmanin adi GORUNMEZ.

### Nerede gecerli

- Sayfa basligi, metadata, SEO, sekme adi
- Logo yolu ve `alt` metni — yanlis logoyu gostermektense hic logo gosterme
- E-posta konusu, gonderen adi, imza, otomatik yanit
- Belge/Excel uretimi (`creator`, antet, altbilgi)
- HTTP `user-agent`, webhook baslik adlari
- Musteriye giden her metin

### Istisnalar (marka MESRU)

- `backend/src/db/seed/sql/` — marka zaten burada durmali; kuralin amaci bu
- `.env*` — dagitim yapilandirmasi
- `*.md` — belge
- Teknik tanimlayicilar: CSS sinifi, localStorage anahtari, paket adi, tenant
  anahtari, PM2 sureci, veritabani adi, ssh host takma adi
- **Proje icerigi** (`MODULE_REGISTRY` gibi bolum tanimlari) — baska firma icin
  bastan yazilir; denetim bunlari "yeniden yazilacak" olarak RAPORLAR, bloklamaz

### Denetim

```bash
node scripts/marka-denetimi.mjs      # veya: npm run marka:denetim
```

Deploy kapisidir (`scripts/deploy.sh`), secret-scan ile ayni sirada calisir.
Yeni bir proje acildiginda bu betik kopyalanir ve `MARKALAR` listesi o projenin
markalariyla doldurulur.

**Yeni kod yazarken:** gorunen bir metne marka adi yazma durtusu geldiginde,
once "bu baska bir firmada ne gorunmeli?" diye sor. Cevap "onun adi" ise deger
veriden gelmelidir.
