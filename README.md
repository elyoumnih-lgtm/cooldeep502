# Cooldeep502

PWA لتشغيل الأغاني: Cloudflare Pages + Functions + D1 + R2.
فيه: حسابات، مفضلة، playlists، أغلفة، ومشغل كامل.

## الإعداد
1. `npm i -g wrangler && wrangler login`
2. `wrangler d1 create cooldeep502` ← حط الـ `database_id` فـ `wrangler.toml`
3. `wrangler d1 execute cooldeep502 --remote --file=schema.sql`
   - إلا كنتي دازا النسخة القديمة: دير غير `ALTER TABLE songs ADD COLUMN cover_key TEXT;` وبعدها شغل schema.sql
4. `wrangler r2 bucket create cooldeep502-songs`
5. Push للـ GitHub، ومن Cloudflare: Workers & Pages → Create → Pages → Connect to Git
   - Build command: خاوي — Output directory: `public`
6. Settings → Bindings: D1 `DB` و R2 `BUCKET`
7. Settings → Variables: زيد `ADMIN_EMAIL` = الإيميل ديالك
8. سجل فالتطبيق بنفس الإيميل: غادي تبان ليك أزرار الرفع والحذف (غير ليك).

## Play Store
- جيب `public/icon-192.png` و `public/icon-512.png`
- https://www.pwabuilder.com ← AAB (TWA)
- زيد `public/.well-known/assetlinks.json` بالـ SHA-256 ديال مفتاح التوقيع
- Play كيطلب سياسة خصوصية (كتجمع إيميلات): حط رابطها فالـ listing
