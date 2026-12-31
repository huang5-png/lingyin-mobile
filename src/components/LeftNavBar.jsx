import { memo } from 'react'
import './LeftNavBar.css'

const MORE_VIEWS = ['more', 'recent-plays', 'download', 'annual-report']

const navItems = [
  {
    id: 'library',
    title: '我的库',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        <polyline points="9 22 9 12 15 12 15 22" />
      </svg>
    ),
  },
  {
    id: 'discover',
    title: '发现',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="12" cy="12" r="10" />
        <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
      </svg>
    ),
  },
  {
    id: 'playlist',
    title: '播放列表',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <line x1="8" y1="6" x2="21" y2="6" />
        <line x1="8" y1="12" x2="21" y2="12" />
        <line x1="8" y1="18" x2="21" y2="18" />
        <line x1="3" y1="6" x2="3.01" y2="6" />
        <line x1="3" y1="12" x2="3.01" y2="12" />
        <line x1="3" y1="18" x2="3.01" y2="18" />
      </svg>
    ),
  },
  {
    id: 'more',
    title: '更多',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none" />
        <circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
]

const LeftNavBar = memo(function LeftNavBar({ currentView, onViewChange, lastPlayedAudio, onContinueListen }) {
  const hasLastPlayed = lastPlayedAudio && lastPlayedAudio.workId
  const isMoreActive = MORE_VIEWS.includes(currentView)
  const isLibraryActive = currentView === 'library' || currentView === 'favorites'
  // 设置弹窗/标签管理弹窗从「更多」进入，弹窗打开时由 App 传入的 currentView 仍为 'more'

  const isItemActive = (id) => {
    if (id === 'more') return isMoreActive
    if (id === 'library') return isLibraryActive
    return currentView === id
  }

  return (
    <div className="left-nav-bar">
      {hasLastPlayed && (
        <div
          className="nav-continue-listen"
          title={`继续听：${lastPlayedAudio.title}`}
          onClick={onContinueListen}
        >
          <div className="nav-continue-cover">
            {lastPlayedAudio.cover ? (
              <img src={lastPlayedAudio.cover} alt="" loading="lazy" decoding="async" />
            ) : (
              <div className="nav-continue-cover-placeholder">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 18V5l12-2v13"/>
                  <circle cx="6" cy="18" r="3"/>
                  <circle cx="18" cy="16" r="3"/>
                </svg>
              </div>
            )}
            <div className="nav-continue-overlay">
              <svg viewBox="0 0 24 24" fill="currentColor">
                <polygon points="5 3 19 12 5 21 5 3"/>
              </svg>
            </div>
          </div>
          <div className="nav-continue-progress">
            <div
              className="nav-continue-progress-fill"
              style={{ width: `${lastPlayedAudio.percentage || 0}%` }}
            />
          </div>
        </div>
      )}
      <div className="nav-items">
        {navItems.map(item => (
          <button
            key={item.id}
            type="button"
            className={`nav-item ${isItemActive(item.id) ? 'active' : ''}`}
            title={item.title}
            onClick={() => onViewChange(item.id)}
          >
            {item.icon}
            <span className="nav-label">{item.title}</span>
          </button>
        ))}
      </div>
    </div>
  )
})

export default LeftNavBar