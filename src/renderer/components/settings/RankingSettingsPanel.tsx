import { useState } from 'react'
import { message } from 'antd'
import { EyeOutlined, EyeInvisibleOutlined, SyncOutlined, CloudDownloadOutlined } from '@ant-design/icons'
import type { RankingConfig, RankingSyncStatus } from '../../../shared/types'

interface Props {
  cfg: RankingConfig
  status: RankingSyncStatus | null
  onChange: (patch: Partial<RankingConfig>) => void
  onStatusChange: (status: RankingSyncStatus) => void
}

function formatLocalTime(iso: string | null): string {
  if (!iso) return '尚未记录'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

export default function RankingSettingsPanel({ cfg, status, onChange, onStatusChange }: Props) {
  const [showToken, setShowToken] = useState(false)
  const [syncingNow, setSyncingNow] = useState(false)
  const [crawlingNow, setCrawlingNow] = useState(false)

  const handleSyncNow = async () => {
    setSyncingNow(true)
    try {
      // 先把当前输入框里的地址和令牌保存，再立即同步
      await window.api.saveRankingConfig(cfg)
      const res = await window.api.syncRankingNow(false)
      onStatusChange(res.status)
      if (res.result.success) {
        message.success(res.result.message)
      } else {
        message.error(res.result.message)
      }
    } catch (e: any) {
      message.error('同步失败: ' + (e?.message || e))
    } finally {
      setSyncingNow(false)
    }
  }

  const handleCrawlNow = async () => {
    setCrawlingNow(true)
    try {
      const res = await window.api.crawlRankingNow()
      onStatusChange(res.status)
      if (res.result.success) {
        message.success(res.result.message)
      } else {
        message.warning(res.result.message)
      }
    } catch (e: any) {
      message.error('抓取失败: ' + (e?.message || e))
    } finally {
      setCrawlingNow(false)
    }
  }

  return (
    <div>
      <div className="settings-section-title">榜单同步与自动抓取</div>

      <div className="form-group">
        <label className="form-label">中转服务器地址（国内直连，不走代理）</label>
        <input
          className="form-input"
          placeholder="http://your-relay-host:8787"
          value={cfg.relayUrl}
          onChange={(e) => onChange({ relayUrl: e.target.value })}
        />
      </div>

      <div className="form-group">
        <label className="form-label">同步令牌（X-Sync-Token）</label>
        <div style={{ position: 'relative' }}>
          <input
            className="form-input"
            type={showToken ? 'text' : 'password'}
            style={{ paddingRight: 36 }}
            placeholder="请输入中转服务器令牌"
            value={cfg.relayToken}
            onChange={(e) => onChange({ relayToken: e.target.value })}
          />
          <button
            type="button"
            onClick={() => setShowToken((v) => !v)}
            title={showToken ? '隐藏令牌' : '显示令牌'}
            style={{
              position: 'absolute',
              right: 8,
              top: '50%',
              transform: 'translateY(-50%)',
              border: 'none',
              background: 'transparent',
              color: '#6b7280',
              cursor: 'pointer',
              padding: 4,
              display: 'flex',
              alignItems: 'center'
            }}
          >
            {showToken ? <EyeInvisibleOutlined /> : <EyeOutlined />}
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12, margin: '14px 0 18px' }}>
        <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', fontSize: 13 }}>
          <input
            type="checkbox"
            checked={cfg.relaySyncEnabled}
            onChange={(e) => onChange({ relaySyncEnabled: e.target.checked })}
            style={{ accentColor: 'var(--candao-pink)', width: 16, height: 16, marginTop: 2 }}
          />
          <div>
            <span>启用中转历史数据同步</span>
            <div style={{ fontSize: 11, color: 'var(--candao-text-muted)', marginTop: 2 }}>
              应用启动时同步一次，之后每 6 小时自动同步，补齐关机期间断记的期数与翻译词典
            </div>
          </div>
        </label>

        <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, cursor: 'pointer', fontSize: 13 }}>
          <input
            type="checkbox"
            checked={cfg.localCrawlEnabled}
            onChange={(e) => onChange({ localCrawlEnabled: e.target.checked })}
            style={{ accentColor: 'var(--candao-pink)', width: 16, height: 16, marginTop: 2 }}
          />
          <div>
            <span>启用本地定时抓取 FANZA 实时榜前 100（2D AV）</span>
            <div style={{ fontSize: 11, color: 'var(--candao-text-muted)', marginTop: 2 }}>
              应用启动后立刻抓一期，之后每 10 分钟（对齐 :01/:11/:21…）自动抓取，走项目代理配置；托盘常驻期间照常运行
            </div>
          </div>
        </label>
      </div>

      <div style={{ display: 'flex', gap: 10, marginBottom: 18, flexWrap: 'wrap' }}>
        <button
          type="button"
          className="btn-succubus btn-succubus-primary"
          disabled={syncingNow || status?.syncing}
          onClick={handleSyncNow}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
        >
          <SyncOutlined spin={syncingNow || status?.syncing} />
          <span>{syncingNow || status?.syncing ? '正在同步...' : '立即同步'}</span>
        </button>

        <button
          type="button"
          className="btn-succubus btn-succubus-secondary"
          disabled={crawlingNow || status?.crawling}
          onClick={handleCrawlNow}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
        >
          <CloudDownloadOutlined />
          <span>{crawlingNow || status?.crawling ? '正在抓取...' : '立即抓取一期'}</span>
        </button>
      </div>

      <div className="settings-divider" />

      <div className="settings-section-title">运行状态与本地数据</div>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: '1fr 1fr',
          gap: 10,
          marginBottom: 12
        }}
      >
        <div
          style={{
            padding: '10px 12px',
            borderRadius: 10,
            border: '1px solid var(--candao-border)',
            background: 'var(--candao-bg)'
          }}
        >
          <div style={{ fontSize: 11, color: 'var(--candao-text-muted)', marginBottom: 4 }}>本地快照总数</div>
          <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--candao-pink)' }}>
            {status?.totalSnapshots ?? 0}{' '}
            <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--candao-text-secondary)' }}>
              期（中转 {status?.relaySnapshots ?? 0} / 本地 {status?.localSnapshots ?? 0}）
            </span>
          </div>
        </div>

        <div
          style={{
            padding: '10px 12px',
            borderRadius: 10,
            border: '1px solid var(--candao-border)',
            background: 'var(--candao-bg)'
          }}
        >
          <div style={{ fontSize: 11, color: 'var(--candao-text-muted)', marginBottom: 4 }}>覆盖窗口范围</div>
          <div style={{ fontSize: 12, fontWeight: 500, color: 'var(--candao-text)' }}>
            {status?.windowStartUtc && status?.windowEndUtc
              ? `${formatLocalTime(status.windowStartUtc).slice(0, 16)} ~ ${formatLocalTime(status.windowEndUtc).slice(0, 16)}`
              : '暂无快照数据'}
          </div>
        </div>
      </div>

      <div
        style={{
          padding: '10px 12px',
          borderRadius: 10,
          border: '1px solid var(--candao-border)',
          background: 'var(--candao-bg)',
          fontSize: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 8
        }}
      >
        <div>
          <span style={{ color: 'var(--candao-text-muted)' }}>上次中转同步：</span>
          <span style={{ fontWeight: 500 }}>{formatLocalTime(status?.lastSyncAt ?? null)}</span>
          {status?.lastSyncMessage && (
            <div
              style={{
                marginTop: 3,
                color: status.lastSyncOk === false ? '#ef4444' : '#22c55e'
              }}
            >
              {status.lastSyncMessage}
            </div>
          )}
        </div>
        <div style={{ borderTop: '1px dashed var(--candao-border)', paddingTop: 8 }}>
          <span style={{ color: 'var(--candao-text-muted)' }}>上次本地抓取：</span>
          <span style={{ fontWeight: 500 }}>{formatLocalTime(status?.lastCrawlAt ?? null)}</span>
          {status?.lastCrawlMessage && (
            <div
              style={{
                marginTop: 3,
                color: status.lastCrawlOk === false ? '#f59e0b' : '#22c55e'
              }}
            >
              {status.lastCrawlMessage}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
