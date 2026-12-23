import { defineConfig } from 'vite'
import tailwind from '@tailwindcss/vite'
export default defineConfig({
  plugins: [tailwind()],
  build: { outDir: 'dist/web', emptyOutDir: true, sourcemap: false, target: 'es2022' },
  server: { host: '127.0.0.1', fs: { strict: true }, proxy: { '/api': 'http://127.0.0.1:47831' } },
})
