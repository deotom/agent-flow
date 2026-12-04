import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'path'
import type { UserConfig } from 'vite'

interface BuildTarget {
  outDir: string
  entry: string
  name: string
  define: Record<string, string>
  externalAssets?: boolean
  entryFileName?: string
  cssFileName?: string
  emptyOutDir?: boolean
}

export function createBuildConfig(target: BuildTarget): UserConfig {
  const entryFile = target.entryFileName ?? 'index.js'
  const cssFile = target.cssFileName ?? 'index.css'
  const emptyOutDir = target.emptyOutDir ?? true
  const assetFileNames = (info: { names?: string[] }) => {
    if (info.names?.[0]?.endsWith('.css')) return cssFile
    return target.externalAssets ? '[name]-[hash][extname]' : '[name].[ext]'
  }
  const externalBuild = target.externalAssets
    ? {
        cssCodeSplit: false,
        assetsInlineLimit: (filePath: string) =>
          /\.(webp|png|jpe?g|avif)$/i.test(filePath) ? false : undefined,
        rollupOptions: {
          input: resolve(__dirname, target.entry),
          output: {
            format: 'iife' as const,
            name: target.name,
            entryFileNames: entryFile,
            inlineDynamicImports: true,
            assetFileNames,
          },
        },
      }
    : {
        lib: {
          entry: resolve(__dirname, target.entry),
          formats: ['iife' as const],
          name: target.name,
          fileName: () => entryFile.replace(/\.js$/, ''),
          cssFileName: cssFile.replace(/\.css$/, ''),
        },
        rollupOptions: {
          output: {
            entryFileNames: entryFile,
            assetFileNames,
          },
        },
      }

  return {
    ...(target.externalAssets ? { base: '/' } : {}),
    plugins: [
      react(),
      tailwindcss(),
    ],
    resolve: {
      alias: {
        '@': resolve(__dirname),
      },
    },
    publicDir: false,
    build: {
      outDir: resolve(__dirname, target.outDir),
      emptyOutDir,
      sourcemap: false,
      minify: true,
      ...externalBuild,
    },
    define: {
      'process.env.NODE_ENV': '"production"',
      ...target.define,
    },
  }
}
