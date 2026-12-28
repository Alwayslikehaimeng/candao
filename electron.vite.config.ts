import { copyFileSync, existsSync, mkdirSync, realpathSync } from 'fs'
import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'

// Windows 下 Rollup/Vite 对驱动器盘符大小写敏感，小写盘符（如 a:\...）与真实路径（A:\...）混用时
// 会将同一模块打包成两份独立实例（如 database/schema.ts 的 db 单例分裂）。
const canonicalRoot = (() => {
  if (process.platform === 'win32') {
    try {
      const realCwd = realpathSync.native(process.cwd())
      if (realCwd !== process.cwd()) {
        process.chdir(realCwd)
      }
      return realpathSync.native(__dirname)
    } catch {
      return __dirname
    }
  }
  return __dirname
})()

function normalizeWinDrivePlugin(): Plugin {
  return {
    name: 'normalize-win-drive-case',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (process.platform !== 'win32') return null
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
      if (resolved && !resolved.external && /^[a-z]:/.test(resolved.id)) {
        return {
          ...resolved,
          id: resolved.id[0].toUpperCase() + resolved.id.slice(1)
        }
      }
      return null
    }
  }
}

/** 仅复制唯一必需的 sql-wasm.wasm (~660KB) 与 sql-wasm.js (~47KB) 至 out/main/，彻底告别 19.1MB 整包 node_modules/sql.js */
function copySqlWasmPlugin(): Plugin {
  return {
    name: 'copy-sql-wasm',
    closeBundle() {
      const outDir = resolve(canonicalRoot, 'out/main')
      mkdirSync(outDir, { recursive: true })
      for (const file of ['sql-wasm.wasm', 'sql-wasm.js']) {
        const src = resolve(canonicalRoot, 'node_modules/sql.js/dist', file)
        if (existsSync(src)) {
          copyFileSync(src, resolve(outDir, file))
        }
      }
    }
  }
}

export default defineConfig({
  main: {
    plugins: [normalizeWinDrivePlugin(), copySqlWasmPlugin()],
    resolve: {
      alias: {
        '@main': resolve(canonicalRoot, 'src/main'),
        '@shared': resolve(canonicalRoot, 'src/shared')
      }
    },
    build: {
      minify: 'esbuild',
      rollupOptions: {
        external: ['electron']
      }
    }
  },
  preload: {
    plugins: [normalizeWinDrivePlugin()],
    build: {
      minify: 'esbuild',
      rollupOptions: {
        external: ['electron']
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@renderer': resolve(canonicalRoot, 'src/renderer'),
        '@shared': resolve(canonicalRoot, 'src/shared')
      }
    },
    plugins: [react()],
    build: {
      minify: 'esbuild'
    }
  }
})
