import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary fallbackTitle="Aryan Agency System Notice">
      <App />
    </ErrorBoundary>
  </StrictMode>,
);

// Register PWA service worker with automatic silent updates (skip inside native Capacitor shell)
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  const isNativeShell = Boolean((window as any).Capacitor?.isNativePlatform?.());
  const isSecureContextForSW =
    window.location.protocol === 'https:' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1';

  if (!isNativeShell && isSecureContextForSW) {
    window.addEventListener('load', () => {
      const hadController = Boolean(navigator.serviceWorker.controller);
      let reloadingForUpdate = false;

      navigator.serviceWorker.addEventListener('controllerchange', () => {
        // Only auto-reload when upgrading from an already-installed version (prevents first-visit double load & loops)
        if (!hadController || reloadingForUpdate) return;
        reloadingForUpdate = true;
        window.location.reload();
      });

      navigator.serviceWorker
        .register('/sw.js', { scope: '/', updateViaCache: 'none' })
        .then((registration) => {
          const checkUpdate = () => {
            registration.update().catch(() => {});
          };

          // Activate newly installed worker immediately
          if (registration.waiting) {
            registration.waiting.postMessage({ type: 'SKIP_WAITING' });
          }
          registration.addEventListener('updatefound', () => {
            const newWorker = registration.installing;
            if (!newWorker) return;
            newWorker.addEventListener('statechange', () => {
              if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                newWorker.postMessage({ type: 'SKIP_WAITING' });
              }
            });
          });

          // Check on resume & periodically so phones always receive updates without reinstalling
          document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') checkUpdate();
          });
          window.addEventListener('focus', checkUpdate);
          setInterval(checkUpdate, 15 * 60 * 1000);
        })
        .catch(() => {
          // Non-fatal: app continues working normally if SW registration is blocked by browser/webview
        });
    });
  }
}
