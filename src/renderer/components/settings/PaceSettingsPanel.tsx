import { useEffect, useState } from 'react'
import { message } from 'antd'
import type { MpvPaceConfig, MpvPaceStatus, MpvCooldownMode } from '../../../shared/types'

const COOLDOWN_PRESETS = ['Alt+C', 'Alt+X', 'F8', 'Control+Shift+C']

function keyEventToAccelerator(e: KeyboardEvent): string | null {
  const parts: string[] = []
  if (e.ctrlKey) parts.push('Control')
  if (e.altKey) parts.push('Alt')
  if (e.shiftKey) parts.push('Shift')
  if (e.metaKey) parts.push('Super')

  const code = e.code
  if (
    ['ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'ShiftLeft', 'ShiftRight', 'MetaLeft', 'MetaRight'].includes(
      code
    )
  ) {
    return null
  }

  let mainKey = ''
  if (/^Key[A-Z]$/.test(code)) {
    mainKey = code.slice(3)
  } else if (/^Digit[0-9]$/.test(code)) {
    mainKey = code.slice(5)
  } else if (/^F([1-9]|1[0-2])$/.test(code)) {
    mainKey = code
  } else if (code === 'Space') {
    mainKey = 'Space'
  } else if (code === 'Backquote') {
    mainKey = '`'
  } else if (code === 'Minus') {
    mainKey = '-'
  } else if (code === 'Equal') {
    mainKey = '='
  } else if (['Tab', 'Backspace', 'Delete', 'Insert', 'Home', 'End', 'PageUp', 'PageDown'].includes(code)) {
    mainKey = code
  } else if (code.startsWith('Arrow')) {
    mainKey = code.replace('Arrow', '')
  } else {
    return null
  }

  if (parts.length === 0 && !/^F([1-9]|1[0-2])$/.test(mainKey)) {
    return null
  }
  return [...parts, mainKey].join('+')
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return m > 0 ? `${m} 分 ${s} 秒` : `${s} 秒`
}

interface Props {
  cfg: MpvPaceConfig
  status: MpvPaceStatus | null
  onChange: (patch: Partial<MpvPaceConfig>) => void
  onRefreshStatus: () => void
}

export default function PaceSettingsPanel({ cfg, status, onChange, onRefreshStatus }: Props) {
  const [recording, setRecording] = useState(false)
  const [detecting, setDetecting] = useState(false)

  useEffect(() => {
    if (!recording) return
    window.api.setMpvPaceShortcutSuspended(true).catch(() => {})
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.code === 'Escape') {
        setRecording(false)
        return
      }
      const acc = keyEventToAccelerator(e)
      if (acc) {
        onChange({ cooldownShortcut: acc })
        setRecording(false)
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.api.setMpvPaceShortcutSuspended(false).catch(() => {})
    }
  }, [recording, onChange])

  const handleBrowseMpv = async () => {
    const picked = await window.api.openExecutableDialog([{ name: 'MPV 可执行文件', extensions: ['exe'] }])
    if (picked) {
      onChange({ mpvPath: picked })
    }
  }

  const handleDetectMpv = async () => {
    setDetecting(true)
    try {
      const detected = await window.api.detectMpvPath()
      if (detected) {
        onChange({ mpvPath: detected })
        message.success(`已检测到 MPV：${detected}`)
      } else {
        message.warning('未自动检测到 mpv.exe，请手动浏览选择')
      }
      onRefreshStatus()
    } finally {
      setDetecting(false)
    }
  }

  const effectivePath = cfg.mpvPath || status?.detectedMpvPath || ''

  return (
    <div>
      {/* 实时状态栏 */}
      <div
        style={{
          padding: '10px 14px',
          borderRadius: 10,
          marginBottom: 16,
          background: status?.connected ? 'rgba(22,163,74,0.08)' : 'rgba(107,114,128,0.08)',
          border: `1px solid ${status?.connected ? 'rgba(22,163,74,0.3)' : 'rgba(107,114,128,0.22)'}`,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          flexWrap: 'wrap'
        }}
      >
        <div style={{ fontSize: 12, color: 'var(--candao-text)' }}>
          <div style={{ fontWeight: 600, marginBottom: 2 }}>
            {status?.connected
              ? status.inCooldown
                ? `MPV 冷却倒计时中：剩余 ${status.cooldownRemaining} 秒`
                : status.isPaused
                  ? `MPV 已连接（暂停中）· 本场已持续 ${formatDuration(status.activePlaySeconds)}`
                  : `MPV 已连接播放中 · 本场已持续 ${formatDuration(status.activePlaySeconds)}`
              : effectivePath
                ? 'MPV 未在播放，点播视频时自动挂载节奏控制'
                : '未检测到 mpv.exe，请在下方指定路径'}
          </div>
          {effectivePath && (
            <div style={{ fontSize: 11, color: 'var(--candao-text-muted)' }}>当前路径：{effectivePath}</div>
          )}
        </div>
        {status?.connected && (
          <button
            type="button"
            className="btn-succubus btn-succubus-secondary"
            style={{ fontSize: 12, padding: '5px 12px' }}
            onClick={() => window.api.toggleMpvCooldown()}
          >
            {status.inCooldown ? '提前恢复播放' : '立即冷却一次'}
          </button>
        )}
      </div>

      {/* MPV 联动基础 */}
      <div className="settings-section-title">MPV 播放器联动</div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 12, fontSize: 13 }}>
        <input
          type="checkbox"
          checked={cfg.enabled}
          onChange={(e) => onChange({ enabled: e.target.checked })}
          style={{ accentColor: 'var(--candao-pink)', width: 16, height: 16 }}
        />
        <span>通过 MPV IPC 模式启动播放（支持原生黑屏倒计时与自动控节奏）</span>
      </label>
      <div className="form-group" style={{ marginBottom: 14 }}>
        <label className="form-label">MPV 路径（留空则自动识别系统关联的 mpv.exe）</label>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            className="form-input"
            placeholder={status?.detectedMpvPath || '例如 A:\\mpv\\mpv.exe'}
            value={cfg.mpvPath}
            onChange={(e) => onChange({ mpvPath: e.target.value })}
            style={{ flex: 1 }}
          />
          <button type="button" className="btn-succubus btn-succubus-secondary" onClick={handleBrowseMpv}>
            浏览
          </button>
          <button
            type="button"
            className="btn-succubus btn-succubus-secondary"
            disabled={detecting}
            onClick={handleDetectMpv}
          >
            {detecting ? '检测中...' : '自动检测'}
          </button>
        </div>
      </div>

      <div className="settings-divider" />

      {/* 一键冷却 */}
      <div className="settings-section-title">一键冷却</div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 12, fontSize: 13 }}>
        <input
          type="checkbox"
          checked={cfg.cooldownEnabled}
          onChange={(e) => onChange({ cooldownEnabled: e.target.checked })}
          style={{ accentColor: 'var(--candao-pink)', width: 16, height: 16 }}
        />
        <span>启用全局一键冷却热键（冷却期间再按一次可提前恢复）</span>
      </label>

      {cfg.cooldownEnabled && (
        <>
          <div className="form-row">
            <div className="form-group">
              <label className="form-label">全局快捷键</label>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button
                  type="button"
                  className="btn-succubus btn-succubus-secondary"
                  style={{
                    minWidth: 150,
                    justifyContent: 'center',
                    borderColor: recording ? 'var(--candao-pink)' : undefined,
                    color: recording ? 'var(--candao-pink)' : undefined
                  }}
                  onClick={() => setRecording((v) => !v)}
                >
                  {recording ? '请按下组合键...' : cfg.cooldownShortcut || '点击录键'}
                </button>
                <span style={{ fontSize: 12, color: status?.shortcutRegistered ? '#15803d' : '#6b7280' }}>
                  {status?.shortcutRegistered ? '已生效' : '保存后生效'}
                </span>
              </div>
              <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                {COOLDOWN_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => onChange({ cooldownShortcut: preset })}
                    style={{
                      padding: '3px 9px',
                      borderRadius: 6,
                      fontSize: 11,
                      cursor: 'pointer',
                      border:
                        cfg.cooldownShortcut === preset
                          ? '1px solid var(--candao-pink)'
                          : '1px solid rgba(156,163,175,0.4)',
                      background: cfg.cooldownShortcut === preset ? 'rgba(255,143,177,0.14)' : 'transparent',
                      color: cfg.cooldownShortcut === preset ? 'var(--candao-pink)' : 'var(--candao-text-muted)'
                    }}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </div>
            <div className="form-group">
              <label className="form-label">冷却倒计时（秒）</label>
              <input
                className="form-input"
                type="number"
                min={5}
                max={300}
                value={cfg.cooldownSeconds}
                onChange={(e) => onChange({ cooldownSeconds: parseInt(e.target.value) || 20 })}
              />
            </div>
          </div>

          <div className="form-group" style={{ marginBottom: 12 }}>
            <label className="form-label">冷却时画面表现（结束后均从暂停处继续播放）</label>
            <div style={{ display: 'flex', gap: 8 }}>
              {(
                [
                  { value: 'blackout', label: '黑屏呼吸倒计时' },
                  { value: 'open_url', label: '打开指定网址' },
                  { value: 'overlay_only', label: '保留画面倒计时' }
                ] as { value: MpvCooldownMode; label: string }[]
              ).map((opt) => (
                <div
                  key={opt.value}
                  onClick={() =>
                    onChange({
                      cooldownMode: opt.value,
                      cooldownBlackout: opt.value !== 'overlay_only'
                    })
                  }
                  className={`settings-card ${cfg.cooldownMode === opt.value ? 'active' : ''}`}
                  style={{ flex: 1, textAlign: 'center', padding: '8px 10px' }}
                >
                  <div
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      color: cfg.cooldownMode === opt.value ? 'var(--candao-pink)' : 'var(--candao-text)'
                    }}
                  >
                    {opt.label}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {cfg.cooldownMode === 'open_url' && (
            <div className="form-group" style={{ marginBottom: 14 }}>
              <label className="form-label">冷却时自动打开的网址（触发时自动最小化 MPV，倒计时结束弹回继续播）</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  className="form-input"
                  placeholder="https://www.bilibili.com"
                  value={cfg.cooldownUrl}
                  onChange={(e) => onChange({ cooldownUrl: e.target.value })}
                  style={{ flex: 1 }}
                />
                <button
                  type="button"
                  className="btn-succubus btn-succubus-secondary"
                  onClick={() => {
                    const raw = (cfg.cooldownUrl || '').trim()
                    if (!raw) {
                      message.warning('请先填写网址')
                      return
                    }
                    const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`
                    window.api.openExternal(url)
                  }}
                >
                  测试打开
                </button>
              </div>
            </div>
          )}
        </>
      )}

      <div className="settings-divider" />

      {/* 间歇节拍 */}
      <div className="settings-section-title">间歇节拍（自动控场）</div>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', marginBottom: 12, fontSize: 13 }}>
        <input
          type="checkbox"
          checked={cfg.intervalEnabled}
          onChange={(e) => onChange({ intervalEnabled: e.target.checked })}
          style={{ accentColor: 'var(--candao-pink)', width: 16, height: 16 }}
        />
        <span>播放时自动循环进入冷却（托盘右键也可随时开关）</span>
      </label>

      {cfg.intervalEnabled && (
        <>
          <div className="form-row">
            <div className="form-group">
              <label className="form-label">间隔模式</label>
              <select
                className="form-input"
                value={cfg.intervalMode}
                onChange={(e) => onChange({ intervalMode: e.target.value as 'fixed' | 'random' })}
              >
                <option value="random">随机区间</option>
                <option value="fixed">固定间隔</option>
              </select>
            </div>
            {cfg.intervalMode === 'fixed' ? (
              <div className="form-group">
                <label className="form-label">每播放多少秒冷却一次</label>
                <input
                  className="form-input"
                  type="number"
                  min={15}
                  max={3600}
                  value={cfg.intervalFixedSeconds}
                  onChange={(e) => onChange({ intervalFixedSeconds: parseInt(e.target.value) || 90 })}
                />
              </div>
            ) : (
              <>
                <div className="form-group">
                  <label className="form-label">最短播放（秒）</label>
                  <input
                    className="form-input"
                    type="number"
                    min={15}
                    max={3600}
                    value={cfg.intervalMinSeconds}
                    onChange={(e) => onChange({ intervalMinSeconds: parseInt(e.target.value) || 60 })}
                  />
                </div>
                <div className="form-group">
                  <label className="form-label">最长播放（秒）</label>
                  <input
                    className="form-input"
                    type="number"
                    min={15}
                    max={3600}
                    value={cfg.intervalMaxSeconds}
                    onChange={(e) => onChange({ intervalMaxSeconds: parseInt(e.target.value) || 120 })}
                  />
                </div>
              </>
            )}
          </div>
          <div className="form-row">
            <div className="form-group">
              <label className="form-label">提前轻提示（秒）</label>
              <input
                className="form-input"
                type="number"
                min={0}
                max={15}
                value={cfg.intervalWarnSeconds}
                onChange={(e) => onChange({ intervalWarnSeconds: parseInt(e.target.value) || 0 })}
              />
            </div>
            <div className="form-group">
              <label className="form-label">每次冷却时长（秒）</label>
              <input
                className="form-input"
                type="number"
                min={5}
                max={300}
                value={cfg.intervalCooldownSeconds}
                onChange={(e) => onChange({ intervalCooldownSeconds: parseInt(e.target.value) || 20 })}
              />
            </div>
          </div>
        </>
      )}

      <div className="settings-divider" />

      {/* 累计时长提示 */}
      <div className="settings-section-title">累计时长提示</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 }}>
          <input
            type="checkbox"
            checked={cfg.milestoneEnabled}
            onChange={(e) => onChange({ milestoneEnabled: e.target.checked })}
            style={{ accentColor: 'var(--candao-pink)', width: 16, height: 16 }}
          />
          <span>每持续播放</span>
        </label>
        <input
          className="form-input"
          type="number"
          min={1}
          max={120}
          disabled={!cfg.milestoneEnabled}
          value={cfg.milestoneMinutes}
          onChange={(e) => onChange({ milestoneMinutes: parseInt(e.target.value) || 5 })}
          style={{ width: 76, height: 32 }}
        />
        <span style={{ fontSize: 13, color: 'var(--candao-text)' }}>分钟，在 MPV 右上角轻闪提示本次已持续时长</span>
      </div>
    </div>
  )
}
