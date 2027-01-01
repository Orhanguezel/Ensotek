// Testler yalnız bu süreçte geçerli, her çalıştırmada rastgele üretilen sırlarla açılır.
import { randomBytes } from 'node:crypto';

for (const name of ['JWT_SECRET', 'COOKIE_SECRET']) {
  process.env[name] ||= randomBytes(40).toString('hex');
}
