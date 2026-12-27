# Yemen Market — بوابة البائع (الدفعة 30): حاوية Next.js standalone
# غير جذر. لا أسرار في الصورة؛ API_BASE_URL وCOOKIE_SECURE من
# بيئة Compose وقت التشغيل. لم تُبنَ في بيئة الدفعة 30 لعدم توفر
# Docker فيها؛ تُبنى حيث يتوفر (docs/DEPLOYMENT.md).

FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# NEXT_PUBLIC_* تُخبز وقت البناء إن وُجدت؛ الافتراضي بلا أصل عام
# مدمج حتى لا تُربط الصورة بنطاق قبل قرار الاستضافة.
RUN npm run build

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production \
    HOSTNAME=0.0.0.0 \
    PORT=3003
WORKDIR /app
RUN mkdir -p /app/.next/cache && chown -R node:node /app
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
USER node
EXPOSE 3003
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3003)+'/').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.js"]
