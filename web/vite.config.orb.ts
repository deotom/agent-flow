import { defineConfig } from 'vite'
import { createBuildConfig } from './vite.config.shared'

export default defineConfig(createBuildConfig({
  outDir: '../app/dist/webview',
  entry: 'orb-entry.tsx',
  name: 'AgentFlowOrb',
  externalAssets: true,
  entryFileName: 'orb.js',
  cssFileName: 'orb.css',
  emptyOutDir: false,
  define: {
    'process.env.NEXT_PUBLIC_DEMO': '"0"',
    'process.env.NEXT_PUBLIC_RELAY_PORT': '""',
    'process.env.AGENT_FLOW_STANDALONE': '"1"',
  },
}))
