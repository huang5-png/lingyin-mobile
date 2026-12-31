import React, { lazy, Suspense } from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './styles/global.css'
import './styles/tokens.css'
import './styles/ui-refine.css'
import './styles/anthropic-fonts.css'
import './styles/adaptive.css'
import './styles/mobile-refine.css'
import { installMobileBridge } from './bridge/mobileAPI'
import { installLogger } from './bridge/logger'

// MiniPlayer 仅桌面迷你浮窗（#mini）使用：改为按需动态加载，避免其 MiniPlayer.css 污染主应用的 body/#root 样式
const MiniPlayer = lazy(() => import('./components/MiniPlayer.jsx'))
const isMiniMode = window.location.hash.includes('mini')

function showFatal(error) {
  console.error('[聆音] 启动失败:', error)
  const root = document.getElementById('root')
  if (root) {
    root.innerHTML =
      '<div style="position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;text-align:center;font:14px/1.6 system-ui;color:#8a8176">' +
      '<svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="#c96442" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3z"/><path d="M3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/></svg>' +
      '<div style="font-weight:600;color:#3d3831">聆音启动遇到问题</div>' +
      '<div style="max-width:320px;word-break:break-word"></div></div>'
    root.querySelector('div:last-child').textContent = String(error?.message || error)
  }
}

async function boot() {
  installLogger()
  try {
    await installMobileBridge()
    ReactDOM.createRoot(document.getElementById('root')).render(
      <React.StrictMode>
        {isMiniMode ? (
          <Suspense fallback={null}>
            <MiniPlayer />
          </Suspense>
        ) : (
          <App />
        )}
      </React.StrictMode>,
    )
  } catch (e) {
    showFatal(e)
  }
}

boot()