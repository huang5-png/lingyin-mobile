import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

export default defineConfig({
  plugins: [react()],
  base: './',
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
  },
  test: {
    include: ['src/**/*.{test,spec}.{js,mjs,jsx}'],
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rollupOptions: {
      output: {
        // 仅把首屏必需的框架/HTTP 基础库拆成稳定 vendor 块；wavesurfer 等由动态 import 自动拆成按需分包
        manualChunks(id) {
          if (!id || !id.includes('node_modules')) return undefined
          const normalized = id.replace(/\\/g, '/')
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(normalized)) return 'vendor-react'
          if (/\/node_modules\/axios\//.test(normalized)) return 'vendor-http'
          return undefined
        },
      },
    },
  },
})
