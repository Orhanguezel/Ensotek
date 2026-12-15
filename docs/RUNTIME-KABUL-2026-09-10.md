# Canlı runtime kabulü — 10 Eylül 2026

## 15 Kasım 2026 işletim güncellemesi

- Kullanıcı kararıyla dört bağımsız site admin paneli durduruldu ve PM2 açılış
  listesinden çıkarıldı: `ensotek-admin-panel`, `ensotek-com-tr-admin-panel`,
  `kuhlturm-admin-panel`, `kompozit-admin-panel`. Aşağıdaki tarihsel tablodaki
  admin portları artık dinlemiyor. ERP paneli ve beş backend çalışmaya devam eder.
- `panel.ensotek.de/` ve diğer üç sitenin `/admin` adresleri ERP'nin
  `/web/<site_key>` ekranına geçici 302 ile yönlenir. API yolları korunur.
  Dört site için ERP köprüsünden servis hesabıyla ürün okuması doğrulandı;
  tüm yazma ekranlarının uçtan uca kabulü bu işlem kapsamında yapılmadı.
- Kullanıcı yalnız ülke tespitini seçti. Beş backend'in sunucuya ait `.env`
  dosyasındaki `GEODATADIR`, `/var/lib/ensotek/geoip-country/<site>` dizinine
  gider. Burada kurulu paketin ülke dosyalarına bağlantılar vardır; şehir verisi
  silinmedi. IPv4/IPv6 ülke tespiti doğrulandı. Tekrar kurulum:
  `scripts/configure-country-geoip.py <site> --apply`, ardından yalnız ilgili
  backend'i sırayla yeniden başlatıp sağlık/ülke kontrolü yap.
- 2 GiB `/swapfile` etkin ve `/etc/fstab` ile kalıcıdır.
- TR frontend ve ERP panelinde PM2 artık doğrudan Next sürecini izler;
  DE frontend standalone Node başlangıcı kullanır. Bellek eşikleri sırasıyla
  450/800/450 MiB'dir. Çalıştırılabilir dosya değişirken eski PM2 tanımı
  silinip yenisi oluşturulmalıdır; `startOrRestart` eski dosya yolunu tutabilir.
- `ensotek-resource-snapshot.timer` her dakika CPU/RSS/PSS ve kullanılabilir
  belleği yerel `/var/log/ensotek-resources/resources.jsonl` dosyasına kaydeder.
  Dosya root erişimlidir; logrotate 14 kopya saklar. Bu ölçüm servisleri yeniden
  başlatmaz ve dışarıya veri göndermez.
- Geri dönüş dosyaları (ortam dosyaları dahil, özel):
  `/var/backups/ensotek-resources-20261115-admin-stop/`. Bunları sohbet veya
  Git'e taşıma. Nginx geri dönüşünde ilgili orijinal dosyayı yerine koy,
  `nginx -t` ile kontrol et ve reload yap. Paneli tekrar açmak için özel
  `dump.pm2.before` içindeki yalnız o panelin tanımını kullan; tüm eski dump'ı
  geri yüklemek diğer iyileştirmeleri ve güncel süreç listesini de geri alır.

## 10 Eylül tarihsel kabul kaydı

Sunucu `vps-Ensotek`, kök `/var/www/Ensotek`. Kaynak düzeltmelerinde native backend `dist` dosyaları ve çalışan süreç birlikte doğrulanır; yalnız TS dosyasını kopyalamak deploy değildir.

| Proje | Veritabanı | API / PM2 | Frontend / PM2 | Admin |
|---|---|---|---|---|
| ensotek_de | ensotek | 8086 / ensotek-backend | 3011 / ensotek-frontend | Statik admin; port bu kabulde doğrulanmadı |
| ensotek_com_tr | ensotek_com_tr_db | 8087 / ensotek-com-tr-backend | 3021 / ensotek-com-tr-frontend | 3024 |
| kuhlturm | kuhlturm_live | 8089 / kuhlturm-backend | 3025 / kuhlturm-frontend | 3023 |
| kompozit | kompozit | 8186 / kompozit-backend | 3020 / kompozit-frontend | Statik admin; port bu kabulde doğrulanmadı |

Backendler Bun `dist/index.js`; ortak TS modülleri restart ile yenilenir. Backend ortamı her uygulamanın sunucudaki `.env` dosyasıdır. Frontend derlemesinde doğru HTTPS public origin gerekir. Sunucu ortam dosyaları yerel arşivle değiştirilmez.

DE/Kühlturm/MOE standalone, TR `.next` dağıtımı kullanır. `scripts/deploy-checklist-frontend.sh` ve `scripts/deploy-checklist-tr-frontend.sh` yedekle/sağlık kontrolü/rollback akışlarını içerir. Image optimizer cache korunur; eski sayfa/veri cache'i yeni build'e taşınmaz. `scripts/warm-public-hero-images.py` hero varyantlarını ısıtır. Sağlık yolu `/api/health`.

Kühlturm artık Ensotek DB'sini veya API'sini kullanmaz; `kuhlturm_runtime` yalnız `kuhlturm_live` yetkilidir. Eski DB arşivleri silinmedi. Sonraki geri dönüşte yeni kayıt farkı değerlendirilmelidir.

Secret içeriği bu belgeye yazılmaz. `.env`, OAuth ve istemci sırları Git'e alınmaz; özel yedekler `/var/backups` altında tutulur. ERP bu kabulün dışında ve yeniden başlatılmadı.

MOE DB hesabı `kompozit_runtime`; yalnız `kompozit` veritabanına yetkilidir. Eski ortak hesabın MOE erişimi kaldırıldı.
