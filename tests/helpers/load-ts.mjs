import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import vm from 'node:vm'

const require = createRequire(import.meta.url)
const esbuild = require('esbuild')
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

/**
 * 使用内置 esbuild 将单个 TypeScript 模块实时打包并在当前 Node 进程中加载执行，
 * 支持可选的 externalMocks（用于拦截 electron 或外部依赖）。
 */
export function loadTsModule(relPath, externalMocks = {}) {
  const entry = resolve(ROOT, relPath)
  const externals = ['electron', 'opencc-js', 'axios', 'sql.js', 'cheerio', ...Object.keys(externalMocks)]
  const result = esbuild.buildSync({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    tsconfig: resolve(ROOT, 'tsconfig.json'),
    write: false,
    external: externals
  })
  const code = result.outputFiles[0].text
  const mod = { exports: {} }
  const localRequire = (id) => {
    if (Object.prototype.hasOwnProperty.call(externalMocks, id)) {
      return externalMocks[id]
    }
    return require(id)
  }
  const fn = vm.runInThisContext(
    `(function(exports, require, module, __filename, __dirname) {\n${code}\n})`,
    { filename: entry }
  )
  fn(mod.exports, localRequire, mod, entry, dirname(entry))
  return mod.exports
}
