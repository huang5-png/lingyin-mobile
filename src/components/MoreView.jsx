import { memo, useState, useEffect } from 'react'
import './MoreView.css'

const GROUPS = [
  {
    title: '播放与历史',
    items: [
      {
        id: 'recent-plays',
        title: '最近播放',
        desc: '回到上次听到的位置，继续聆听',
        icon: (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>
        ),
      },
      {
        id: 'download',
        title: '下载管理',
        desc: '查看下载队列、进度与已完成文件',
        icon: (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
            <polyline points="7 10 12 15 17 10" />
            <line x1="12" y1="15" x2="12" y2="3" />
          </svg>
        ),
      },
      {
        id: 'annual-report',
        title: '使用报告',
        desc: '收听时长、作品与偏好统计',
        icon: (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
            <line x1="16" y1="2" x2="16" y2="6" />
            <line x1="8" y1="2" x2="8" y2="6" />
            <line x1="3" y1="10" x2="21" y2="10" />
            <path d="M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01" />
          </svg>
        ),
      },
    ],
  },
  {
    title: '整理与偏好',
    items: [
      {
        id: '__tags',
        title: '标签管理',
        desc: '重命名、合并、删除作品标签',
        icon: (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
            <line x1="7" y1="7" x2="7.01" y2="7" />
          </svg>
        ),
      },
      {
        id: '__settings',
        title: '设置',
        desc: '外观、播放体验、快捷键与数据管理',
        icon: (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        ),
      },
    ],
  },
]

const MoreView = memo(function MoreView({ onNavigate, onOpenTagManager, onOpenSettings }) {
  const [version, setVersion] = useState('')
  const [logMsg, setLogMsg] = useState(null)

  useEffect(() => {
    let alive = true
    try {
      Promise.resolve(window.electronAPI?.getAppVersion?.()).then((v) => { if (alive && v) setVersion(String(v)) }).catch(() => {})
    } catch (_) {}
    return () => { alive = false }
  }, [])

  const handleClick = (item) => {
    if (item.id === '__tags') onOpenTagManager?.()
    else if (item.id === '__settings') onOpenSettings?.()
    else onNavigate?.(item.id)
  }

  const handleExportLogs = async () => {
    try {
      const fn = window.__lingyinExportLogs
      if (typeof fn !== 'function') { setLogMsg({ type: 'error', text: '当前版本不支持导出日志' }); return }
      setLogMsg({ type: 'info', text: '正在收集设备信息与日志…' })
      const res = await fn()
      if (res?.path) setLogMsg({ type: 'success', text: `日志已保存到：${res.path}` })
      else setLogMsg({ type: 'error', text: `导出失败：${res?.error || '未能写入文件'}` })
    } catch (e) {
      setLogMsg({ type: 'error', text: `导出失败：${e?.message || e}` })
    }
  }

  return (
    <div className="more-view">
      <div className="more-view-inner">
        <div className="more-header">
          <h1 className="more-title">更多</h1>
          <p className="more-subtitle">播放记录、离线下载与偏好设置</p>
        </div>

        {GROUPS.map((group) => (
          <section className="more-group" key={group.title}>
            <div className="more-group-title">{group.title}</div>
            <div className="more-card">
              {group.items.map((item) => (
                <button key={item.id} type="button" className="more-item" onClick={() => handleClick(item)}>
                  <span className="more-item-icon">{item.icon}</span>
                  <span className="more-item-text">
                    <span className="more-item-title">{item.title}</span>
                    <span className="more-item-desc">{item.desc}</span>
                  </span>
                  <svg className="more-item-arrow" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="9 18 15 12 9 6" />
                  </svg>
                </button>
              ))}
            </div>
          </section>
        ))}

        <div className="more-about-card">
          <div className="more-about-row">
            <span className="more-about-name">聆音 · 沉浸式 ASMR 音声播放器</span>
            <span className="more-about-version">{version ? `v${version}` : ''}</span>
          </div>
          {typeof window !== 'undefined' && typeof window.__lingyinExportLogs === 'function' && (
            <button type="button" className="more-log-btn" onClick={handleExportLogs}>
              导出诊断日志
            </button>
          )}
          {logMsg && <div className={`more-log-msg ${logMsg.type}`}>{logMsg.text}</div>}
        </div>
      </div>
    </div>
  )
})

export default MoreView