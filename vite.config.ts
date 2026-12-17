import { defineConfig } from 'vite'

export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('@xterm/')) return 'vendor-xterm'
          if (id.includes('marked')) return 'vendor-marked'
          if (id.includes('fzstd')) return 'vendor-fzstd'
          return undefined
        },
      },
    },
  },
  server: {
    port: 5173,
    strictPort: false,
  },
})
