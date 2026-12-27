# Yemen Market API — الدفعة 30: حزم Docker محلية قابلة للتشغيل.
# هدفان: runtime (تشغيل غير جذر باعتماديات إنتاج فقط) وmigrate
# (خطوة ترحيل/بذرة منفصلة مضبوطة باعتماديات كاملة، لا تُشغَّل
# تلقائياً مع API ولا ترحيل مدمّر). لا أسرار في الصورة أبداً:
# كل القيم من بيئة Compose/مدير أسرار وقت التشغيل.
# ملاحظة صدق: لم تُبنَ هذه الصورة في بيئة الدفعة 30 لعدم توفر
# Docker فيها؛ تُبنى وتُختبر حيث يتوفر (انظر docs/DEPLOYMENT.md).

# ---------- اعتماديات وبناء ----------
FROM node:24-bookworm-slim AS build
WORKDIR /app
# sharp وPrisma يحتاجان openssl وشهادات في صورة slim.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json prisma.config.ts ./
COPY prisma ./prisma
COPY src ./src
RUN npx prisma generate && npm run build

# ---------- اعتماديات إنتاج فقط (مع عميل Prisma المولّد) ----------
FROM build AS prod-deps
RUN npm prune --omit=dev --no-audit --no-fund

# ---------- تشغيل API ----------
FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /var/lib/yemen-market/product-images \
             /var/lib/yemen-market/payment-receipts \
             /var/lib/yemen-market/evidence \
             /var/lib/yemen-market/support \
             /var/lib/yemen-market/account-exports \
             /var/lib/yemen-market/backups-encrypted \
 && chown -R node:node /var/lib/yemen-market /app
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
USER node
EXPOSE 3000
# حيوية العملية فقط؛ الجاهزية (قاعدة البيانات) عبر /health/ready
# يفحصها Compose/المشغّل، فلا تُقتل الحاوية عند قطع القاعدة.
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/main.js"]

# ---------- ترحيل/بذرة (خطوة منفصلة، ملف تعريف migrate/seed) ----------
FROM build AS migrate
ENV NODE_ENV=development
WORKDIR /app
# prisma migrate deploy فقط افتراضياً: لا بذرة ولا ترحيل مدمّر.
# البذرة خطوة صريحة منفصلة (ملف تعريف seed في Compose) وتُرفض
# في الإنتاج بحارس seed.ts وتحقق إقلاع API.
USER node
CMD ["npx", "prisma", "migrate", "deploy"]
