import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.aryanagency.app',
  appName: 'Apna Store',
  webDir: 'dist',
  server: {
    url: 'https://aryanagency.in',
    cleartext: false,
    allowNavigation: ['aryanagency.in', '*.aryanagency.in'],
    errorPath: 'offline.html'
  },
  plugins: {
    PushNotifications: {
      presentationOptions: ['badge', 'sound', 'alert']
    },
    SplashScreen: {
      launchShowDuration: 2500,
      launchAutoHide: true,
      backgroundColor: '#0B1E3F',
      androidSplashResourceName: 'splash',
      androidScaleType: 'CENTER_CROP',
      showSpinner: false,
      splashFullScreen: true,
      splashImmersive: true
    }
  }
};

export default config;
