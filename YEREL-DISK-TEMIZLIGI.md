# Yerel disk temizliği — 29 Ekim 2026

Kullanıcının en az 50 GiB alan açma talimatıyla kullanılmayan bağımlılık ve derleme klasörleri kaldırıldı. Proje kaynakları, yerel değişiklikler, kilit dosyaları, .env/veri dosyaları ve Git geçmişi korundu. Bu işlem canlı sunucuyu değiştirmedi.

Çalıştırmadan/derlemeden önce ilgili workspace kökündeki package.json ve kilit dosyasına göre bağımlılıkları yeniden kurun; Next.js çıktılarını yerelde yeniden derleyin. Sırf temizlik sonrası kontrol için bağımlılıklar yeniden kurulmadı.

Kaldırılan üretilmiş klasörler:

- `node_modules`
- `ERP/node_modules`
- `ERP/backend/node_modules`
- `ensotek_de/frontend/node_modules`
- `ensotek_de/backend/node_modules`
- `kuhlturm/frontend/node_modules`
- `kuhlturm/backend/node_modules`
- `kompozit/frontend/node_modules`
- `kompozit/backend/node_modules`
- `ensotek_com_tr/frontend/node_modules`
- `ensotek_com_tr/backend/node_modules`
- `ERP/admin_panel/.next`
- `ERP/admin_panel/.next-dev`
- `kompozit/admin_panel/.next`

Merkezi işlem kaydı: `/home/orhan/Documents/proje-arsiv-kayitlari/2026-10-29-50gb`.
