import { defineConfig, loadEnv } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const apiTarget = (env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:9888').replace(/\/+$/, '');
  const wsTarget = (env.VITE_WS_PROXY_TARGET || apiTarget.replace(/^http/, 'ws')).replace(/\/+$/, '');

  return {
    base: '/web/',
    plugins: [vue()],
    server: {
      proxy: {
        '/auth': apiTarget,
        '/api': apiTarget,
        '/agents': apiTarget,
        '/agent': apiTarget,
        '/messages': apiTarget,
        '/document': apiTarget,
        '/system': apiTarget,
        '/miniprogram': apiTarget,
        '/minigame': apiTarget,
        '/dashboard': apiTarget,
        '/slides': apiTarget,
        '/scene3d': apiTarget,
        '/promo': apiTarget,
        '/preview': apiTarget,
        '/ws': {
          target: wsTarget,
          ws: true,
        },
      },
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
    },
  };
});
