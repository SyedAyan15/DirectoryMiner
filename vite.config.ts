import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API_PORT = process.env.PORT || '4317';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  server: {
    port: 5317,
    // `npm run dev:web` gives hot reload while the API keeps running on 4317.
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${API_PORT}`,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
});
