import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  return {
    plugins: [react(), tailwindcss()],
    build: {
      // Inline small UI & device brand icons (<20KB) directly into chunks for 0ms flash-free rendering
      assetsInlineLimit: 20480,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-react',
                test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                priority: 20,
              },
              {
                name: 'vendor-icons',
                test: /node_modules[\\/]lucide-react[\\/]/,
                priority: 15,
              },
            ],
          },
        },
      },
    },
    // 严禁把服务端 API Key / Secret 注入前端 bundle，仅暴露公开 OAuth Client ID（如启用）
    define: {
      'import.meta.env.VITE_INTERVALS_ICU_CLIENT_ID': JSON.stringify(
        env.VITE_INTERVALS_ICU_CLIENT_ID || env.INTERVALS_ICU_CLIENT_ID || ''
      ),
      'import.meta.env.VITE_STRAVA_CLIENT_ID': JSON.stringify(
        env.VITE_STRAVA_CLIENT_ID || env.STRAVA_CLIENT_ID || ''
      ),
    },
    server: {
      proxy: {
        '/api': {
          target: `http://localhost:${env.API_PORT || 3001}`,
          changeOrigin: true,
        },
      },
    },
  }
})
