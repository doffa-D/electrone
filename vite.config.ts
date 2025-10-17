import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from "node:path"
import electron from 'vite-plugin-electron/simple'
import renderer from 'vite-plugin-electron-renderer'

// https://vitejs.dev/config/
export default defineConfig({
  base: './',
  plugins: [
    react(), 
    tailwindcss(),
    electron({
      main: {
        entry: 'electron/main.js',
      },
      preload: {
        input: {
          // Expose "MainPreload" to the renderer script
          main: path.join(__dirname, 'electron/preload.js'),
          bubble: path.join(__dirname, 'electron/bubble/BubblePreload.js'),
          popup: path.join(__dirname, 'electron/popup/PopupPreload.js'),
          standalone: path.join(__dirname, 'electron/standalone/StandalonePreload.js'),
        },
        vite: {
          build: {
            rollupOptions: {
              output: {
                inlineDynamicImports: false,
              },
            },
          },
        },
      },
      renderer: {},
    }),
    renderer(),
  ],
  build: {
    outDir: 'dist'
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
})
