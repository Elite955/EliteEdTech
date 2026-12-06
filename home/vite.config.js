import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    rollupOptions: {
      input: {
        main: 'index.html',
        whyUs: 'why-us.html',
      },
    },
  },
  server: { port: 5170, strictPort: true },
  preview: { port: 5170, strictPort: true },
})
