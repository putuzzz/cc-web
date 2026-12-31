import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
export default defineConfig({
  plugins: [react()],
  build: {
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/highlight.js/')) return 'highlight'
          if (id.includes('node_modules/@radix-ui/')) return 'radix'
          if (/node_modules\/(react-markdown|remark-gfm|@assistant-ui\/react-markdown)\//.test(id))
            return 'markdown'
          if (id.includes('node_modules/@assistant-ui/')) return 'assistant-ui'
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return 'react'
        },
      },
    },
  },
})
