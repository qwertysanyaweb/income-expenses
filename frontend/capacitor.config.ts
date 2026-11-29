import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'uz.saldo.mobile',
  appName: 'Saldo',
  loggingBehavior: 'none',
  webDir: 'dist/saldo/browser',
  server: { androidScheme: 'https' },
  android: { path: '../android', adjustMarginsForEdgeToEdge: 'auto' },
};

export default config;
