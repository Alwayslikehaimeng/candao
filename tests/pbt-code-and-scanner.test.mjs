import test from 'node:test'
import assert from 'node:assert/strict'
import * as fc from 'fast-check'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { loadTsModule } from './helpers/load-ts.mjs'

const { parseCode, scanFolder } = loadTsModule('src/main/scanner/scanner.ts')

test('PBT[05a96c6]: scanFolder 对随机目录树仅返回视频扩展名且绝不遗漏合法可读视频', () => {
  const dir = mkdtempSync(join(tmpdir(), 'candao-pbt-scan-'))
  try {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            subdir: fc.constantFrom('', 'sub1', 'sub1/deep'),
            code: fc.constantFrom('SSNI-497', 'ABP-123', 'FC2-PPV-123456', '072015-925'),
            ext: fc.constantFrom('.mp4', '.mkv', '.avi', '.txt', '.jpg', '.srt')
          }),
          { minLength: 1, maxLength: 20 }
        ),
        (files) => {
          const caseDir = mkdtempSync(join(dir, 'case-'))
          const expectedVideoNames = new Set()
          const videoExts = new Set(['.mp4', '.mkv', '.avi', '.wmv', '.flv', '.mov', '.m4v', '.ts', '.rmvb', '.rm'])

          files.forEach((f, idx) => {
            const targetDir = f.subdir ? join(caseDir, f.subdir) : caseDir
            mkdirSync(targetDir, { recursive: true })
            const fileName = `${f.code}_${idx}${f.ext}`
            writeFileSync(join(targetDir, fileName), 'x')
            if (videoExts.has(f.ext)) expectedVideoNames.add(fileName)
          })

          const scanned = scanFolder(caseDir)
          assert.equal(scanned.length, expectedVideoNames.size)
          for (const item of scanned) {
            assert.ok(expectedVideoNames.has(item.file_name))
          }
          rmSync(caseDir, { recursive: true, force: true })
        }
      ),
      { numRuns: 30 }
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('PBT[05a96c6][B-INV-2]: parseCode 抗分辨率/域名/多分隔符干扰且无连字符番号正确规范化', () => {
  fc.assert(
    fc.property(
      fc.constantFrom('JUR', 'ABP', 'SSNI', 'IPX', 'SONE'),
      fc.integer({ min: 100, max: 9999 }),
      fc.constantFrom('-', '_', ''),
      fc.constantFrom('', '[HD1080P] ', 'FHD_2160P_', 'hhd800.com@'),
      (prefix, num, sep, noise) => {
        const res = parseCode(`${noise}${prefix}${sep}${num}.mp4`)
        assert.equal(res, `${prefix}-${num}`)
      }
    ),
    { numRuns: 150 }
  )
  assert.equal(parseCode('FC2 - PPV - 123456.mp4'), 'FC2-PPV-123456')
  assert.equal(parseCode('[HD1080P] SSNI-497.mp4'), 'SSNI-497')
})
