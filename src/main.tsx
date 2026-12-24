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

// Register PWA service worker safely on HTTPS production domain and localhost (skip inside native Capacitor shell)
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  const isNativeShell = Boolean((window as any).Capacitor?.isNativePlatform?.());
  const isSecureContextForSW =
    window.location.protocol === 'https:' ||
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1';

  if (!isNativeShell && isSecureContextForSW) {
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .catch(() => {
          // Non-fatal: app continues working normally if SW registration is blocked by browser/webview
        });
    });
  }
}
