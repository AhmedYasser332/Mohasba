import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  root: path.resolve(__dirname, 'src/native-app'),
  base: './',
  publicDir: path.resolve(__dirname, 'public'),
  plugins: [react(), tailwindcss()],
  css: {
    // Isolate from Next.js root postcss.config.mjs (@tailwindcss/postcss) so Vite uses @tailwindcss/vite cleanly
    postcss: {
      plugins: [],
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: path.resolve(__dirname, 'dist-native'),
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, 'src/native-app/index.html'),
        alarmPopup: path.resolve(__dirname, 'src/native-app/alarm-popup.html'),
      },
    },
  },
});
