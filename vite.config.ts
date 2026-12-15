import { defineConfig } from 'vite'

export default defineConfig({
  base: '/glitch-loop-maker/',
  server: { port: 5173, strictPort: true },
  preview: {
    port: 4173,
    strictPort: true,
    allowedHosts: true,
  },
  build: { target: 'es2022', sourcemap: true },
})
