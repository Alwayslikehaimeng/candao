import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn as realSpawn, execFile } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadTsModule } from './helpers/load-ts.mjs'

const tmpDir = mkdtempSync(join(tmpdir(), 'candao-yimu-'))
test.after(() => {
  rmSync(tmpDir, { recursive: true, force: true })
})

function loadRunnerWithFakeCli(cliCode) {
  const cliPath = join(tmpDir, 'yimu_cli.py')
  writeFileSync(cliPath, cliCode, 'utf-8')
  return loadTsModule('src/main/workflow/yimu-runner.ts', {
    child_process: {
      execFile,
      // 使用真实 Node 子进程执行假 CLI（去掉 python 专用的 -u 参数）
      spawn: (cmd, args, opts) => realSpawn(cmd, args.filter((a) => a !== '-u'), opts)
    },
    './workflow-config': {
      getWorkflowGeneralConfig: () => ({
        yimu_dir: tmpDir,
        yimu_python_path: process.execPath,
        default_check_subtitle: true,
        close_to_tray_when_busy: true,
        enable_xunlei_precheck: true
      })
    }
  })
}

test('原子替换：本地已有 .srt 时先写 .yimu.tmp.srt，成功后原子替换；失败/异常时原 .srt 完整无损且无残留', async () => {
  const videoPath = join(tmpDir, 'ATOM-001.mp4')
  const srtPath = join(tmpDir, 'ATOM-001.srt')
  const tmpSrtPath = join(tmpDir, 'ATOM-001.yimu.tmp.srt')
  writeFileSync(videoPath, 'video')
  writeFileSync(srtPath, 'OLD_SUBTITLE_CONTENT', 'utf-8')
  // 故意放置陈旧的临时文件，验证启动前必须清理（不能被子进程空退出误用来覆盖旧字幕）
  writeFileSync(tmpSrtPath, 'STALE_TEMP_SHOULD_BE_DELETED', 'utf-8')

  // 场景 1：子进程未写出文件但返回 0（若未清理陈旧临时文件就会错误覆盖旧字幕！）
  const modNoWrite = loadRunnerWithFakeCli(`process.exit(0);`)
  await assert.rejects(
    modNoWrite.startYiMuRunner(
      { id: 1, code: 'ATOM-001', title: 't', file_path: videoPath },
      { onProgress: () => {}, onLog: () => {} }
    ).promise
  )
  assert.equal(readFileSync(srtPath, 'utf-8'), 'OLD_SUBTITLE_CONTENT', '原字幕绝不能被陈旧临时文件覆盖')
  assert.equal(existsSync(tmpSrtPath), false, '陈旧临时文件应被清理')

  // 场景 2：子进程正常写出新字幕到 --output（实际为 .yimu.tmp.srt），完成后原子替换
  const modOk = loadRunnerWithFakeCli(`
    const fs = require('fs');
    const idx = process.argv.indexOf('--output');
    const out = process.argv[idx + 1];
    if (!out.endsWith('.yimu.tmp.srt')) process.exit(9);
    fs.writeFileSync(out, 'NEW_YIMU_SUBTITLE_CONTENT', 'utf-8');
    process.exit(0);
  `)
  const res = await modOk.startYiMuRunner(
    { id: 1, code: 'ATOM-001', title: 't', file_path: videoPath },
    { onProgress: () => {}, onLog: () => {} }
  ).promise
  assert.equal(res.outputPath, srtPath)
  assert.equal(readFileSync(srtPath, 'utf-8'), 'NEW_YIMU_SUBTITLE_CONTENT')
  assert.equal(existsSync(tmpSrtPath), false)
})

test('PBT[P-INV-2]: 首次生成（原本无 .srt）中途崩溃或中止时，绝不在目标路径留下残缺 .srt', async () => {
  const videoPath = join(tmpDir, 'FRESH-002.mp4')
  const srtPath = join(tmpDir, 'FRESH-002.srt')
  const tmpSrtPath = join(tmpDir, 'FRESH-002.yimu.tmp.srt')
  writeFileSync(videoPath, 'video')

  const modCrash = loadRunnerWithFakeCli(`
    const fs = require('fs');
    const idx = process.argv.indexOf('--output');
    const out = process.argv[idx + 1];
    fs.writeFileSync(out, 'PARTIAL_BROKEN_SUBTITLE', 'utf-8');
    process.exit(1);
  `)
  await assert.rejects(
    modCrash.startYiMuRunner(
      { id: 2, code: 'FRESH-002', title: 't', file_path: videoPath },
      { onProgress: () => {}, onLog: () => {} }
    ).promise
  )
  assert.equal(existsSync(srtPath), false, '失败时目标路径绝不能出现残缺 .srt')
  assert.equal(existsSync(tmpSrtPath), false, '临时文件必须已清理')
})
