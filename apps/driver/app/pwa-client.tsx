'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  PWA_INSTALL_DISMISSED_KEY, detectPwaPlatform, installDismissedUntil,
  installGuidanceMode, isSecureInstallContext, shouldPromptSwUpdate,
  shouldShowInstallCard, type InstallGuidanceMode,
} from '@/lib/pwa';
import { useLanguage } from './language-client';

/**
 * الدفعة 42 (أساس 27) — عميل PWA واجهة driver: تسجيل الخدمة العاملة
 * (إنتاج فقط)، حالة انقطاع عربية، إرشاد تثبيت عربي (زر عند
 * beforeinstallprompt وإرشاد يدوي Android/iOS عند غيابه وتنبيه HTTPS
 * صريح)، وتحديث آمن بإشعار وزر دون مسح جلسة أو سلة. Web Push تجهيز
 * معطّل موسوم بلا مفاتيح VAPID ولا إرسال مدّعى.
 */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: string }>;
}


export default function PwaClient() {
  const { t } = useLanguage(); // الدفعة 43: إرشاد PWA مترجم من القاموس المركزي
  const [online, setOnline] = useState(true);
  const [updateReady, setUpdateReady] = useState(false);
  const [installEvent, setInstallEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [mode, setMode] = useState<InstallGuidanceMode | null>(null);
  const [dismissedUntil, setDismissedUntil] = useState(0);
  const registrationRef = useRef<ServiceWorkerRegistration | null>(null);
  const reloadingRef = useRef(false);

  useEffect(() => {
    setOnline(navigator.onLine);
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    const installed =
      window.matchMedia('(display-mode: standalone)').matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true;
    const secure = isSecureInstallContext({
      protocol: window.location.protocol,
      hostname: window.location.hostname,
      isSecureContext: window.isSecureContext,
    });
    const platform = detectPwaPlatform(navigator.userAgent, navigator.maxTouchPoints);
    try {
      setDismissedUntil(Number(localStorage.getItem(PWA_INSTALL_DISMISSED_KEY) ?? 0) || 0);
    } catch { /* تخزين معطّل */ }
    setMode(installGuidanceMode({ installed, hasPrompt: false, secure, platform }));
    const onInstall = (event: Event) => {
      event.preventDefault();
      setInstallEvent(event as BeforeInstallPromptEvent);
      setMode(installGuidanceMode({ installed, hasPrompt: true, secure, platform }));
    };
    const onInstalled = () => {
      setInstallEvent(null);
      setMode('installed');
    };
    window.addEventListener('beforeinstallprompt', onInstall);
    window.addEventListener('appinstalled', onInstalled);

    let updateTimer: ReturnType<typeof setInterval> | undefined;
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        void registrationRef.current?.update().catch(() => undefined);
      }
    };
    if (process.env.NODE_ENV === 'production' && 'serviceWorker' in navigator && secure) {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then((registration) => {
          registrationRef.current = registration;
          if (shouldPromptSwUpdate({
            hasWaiting: Boolean(registration.waiting),
            hasController: Boolean(navigator.serviceWorker.controller),
          })) setUpdateReady(true);
          registration.addEventListener('updatefound', () => {
            const worker = registration.installing;
            if (!worker) return;
            worker.addEventListener('statechange', () => {
              if (worker.state === 'installed' && shouldPromptSwUpdate({
                hasWaiting: true,
                hasController: Boolean(navigator.serviceWorker.controller),
              })) setUpdateReady(true);
            });
          });
          // فحص تحديث دوري وعند عودة التبويب؛ التفعيل بطلب المستخدم فقط.
          updateTimer = setInterval(() => void registration.update().catch(() => undefined), 60 * 60 * 1000);
          document.addEventListener('visibilitychange', onVisible);
        })
        .catch(() => undefined);
      const onControllerChange = () => {
        if (reloadingRef.current) return;
        reloadingRef.current = true;
        // إعادة تحميل فقط: كوكيز الجلسة وتخزين السلة/المزامنة لا يُمسحان.
        window.location.reload();
      };
      navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);
      return () => {
        window.removeEventListener('online', goOnline);
        window.removeEventListener('offline', goOffline);
        window.removeEventListener('beforeinstallprompt', onInstall);
        window.removeEventListener('appinstalled', onInstalled);
        navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
        document.removeEventListener('visibilitychange', onVisible);
        if (updateTimer) clearInterval(updateTimer);
      };
    }
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('beforeinstallprompt', onInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const applyUpdate = useCallback(() => {
    const waiting = registrationRef.current?.waiting;
    if (waiting) waiting.postMessage({ type: 'SKIP_WAITING' });
    else window.location.reload();
  }, []);

  const dismissInstall = useCallback(() => {
    const until = installDismissedUntil(Date.now());
    setDismissedUntil(until);
    setInstallEvent(null);
    try { localStorage.setItem(PWA_INSTALL_DISMISSED_KEY, String(until)); } catch { /* أفضل جهد */ }
  }, []);

  const install = useCallback(async () => {
    if (!installEvent) return;
    await installEvent.prompt();
    const choice = await installEvent.userChoice.catch(() => ({ outcome: 'dismissed' }));
    setInstallEvent(null);
    if (choice.outcome !== 'accepted') dismissInstall();
  }, [installEvent, dismissInstall]);

  const showInstall = mode !== null && shouldShowInstallCard({ mode, dismissedUntil, now: Date.now() });

  return (
    <>
      {!online && (
        <div className="pwa-banner pwa-offline" role="alert">{t('pwa.offline.driver')}</div>
      )}
      {updateReady && (
        <div className="pwa-banner pwa-update" role="status">
          <span>{t('pwa.updateAvailable', { app: t('app.driver') })}</span>
          <button type="button" className="pwa-banner-btn" onClick={applyUpdate}>{t('pwa.updateNow')}</button>
          <button type="button" className="pwa-banner-btn" onClick={() => setUpdateReady(false)}>{t('pwa.later')}</button>
        </div>
      )}
      {showInstall && mode === 'prompt' && installEvent && (
        <div className="pwa-install-card" role="status">
          <span>{t('pwa.installPrompt', { app: t('app.driver') })}</span>
          <button type="button" className="pwa-banner-btn" onClick={() => void install()}>{t('pwa.installButton')}</button>
          <button type="button" className="pwa-banner-btn" onClick={dismissInstall}>{t('pwa.notNow')}</button>
        </div>
      )}
      {showInstall && mode !== 'prompt' && mode !== 'installed' && (
        <div className="pwa-install-card" role="status">
          <span>{t('pwa.installTitle', { app: t('app.driver') })}</span>
          <span className="pwa-steps">{t(`pwa.steps.${mode}`)}</span>
          <button type="button" className="pwa-banner-btn" onClick={dismissInstall}>{t('pwa.understoodNotNow')}</button>
        </div>
      )}
    </>
  );
}
