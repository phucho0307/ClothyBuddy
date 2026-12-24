import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
        // Pressing Stop has to reach the server, or it goes on spending AI calls.
        configure: proxy => proxy.on('proxyReq', (out, _, res) => res.on('close', () => out.destroy())),
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './src/test-setup.js',
    testTimeout: 15000,   // the long flows click through several screens; slow machines need room
  },
})
