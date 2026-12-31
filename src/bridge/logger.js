// 手机版运行时诊断日志：拦截 console / 未捕获异常 / 媒体播放事件并本地持久化，
// 设置页「导出日志」会把设备、权限、网络、VPN、数据库、JS 日志、原生日志一起保存到文件。
import { Capacitor, registerPlugin } from '@capacitor/core'

const Native = registerPlugin('LingyinNative')
const STORAGE_KEY = 'lingyin-runtime-logs-v1'
const MAX_LINES = 1200
const PERSIST_LINES = 800
// 运行日志落盘合并间隔：原来是 400ms 一次整包 JSON.stringify + localStorage.setItem，
// 在线播放抖动时 waiting/canplay 事件密集会持续占用主线程；改为 2.5 秒合并写，
// 切后台/隐藏/导出日志时仍会立即强制落盘，日志内容与导出格式不变。
const FLUSH_DELAY_MS = 2500

let logs = []
let installed = false
let flushTimer = null
let seq = 0
let flushCount = 0
let lastFlushMs = 0
let lastFlushBytes = 0

function pad(n, w = 2) { return String(n).padStart(w, '0') }
function localTs(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`
}
function stampFileName(d = new Date()) {
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}
function clamp(s, n = 1600) { s = String(s); return s.length > n ? s.slice(0, n) + `…(+${s.length - n})` : s }
function fmtArg(a) {
  if (a instanceof Error) return clamp((a.stack || `${a.name}: ${a.message}`), 1200)
  if (typeof a === 'string') return clamp(a)
  if (a === undefined) return 'undefined'
  if (a === null) return 'null'
  if (typeof a === 'object') {
    try { return clamp(JSON.stringify(a, (k, v) => (typeof v === 'string' && v.length > 600 ? v.slice(0, 600) + '…' : v)), 1400) } catch { return clamp(String(a)) }
  }
  return String(a)
}

function scheduleFlush() {
  if (flushTimer) return
  flushTimer = setTimeout(() => { flushTimer = null; flushLogs() }, FLUSH_DELAY_MS)
}

export function flushLogs() {
  try {
    if (typeof localStorage === 'undefined') return
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const payload = JSON.stringify(logs.slice(-PERSIST_LINES))
    localStorage.setItem(STORAGE_KEY, payload)
    flushCount += 1
    lastFlushBytes = payload.length
    lastFlushMs = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
    const perf = (window.__lingyinPerf = window.__lingyinPerf || {})
    perf.logger = { flushCount, lastFlushMs: Math.round(lastFlushMs * 10) / 10, lastFlushBytes }
  } catch (_) {}
}

function sanitizeSensitiveText(text) {
  if (!text) return text
  return String(text)
    .replace(/("aiTranslateApiKey"\s*:\s*")[^"]*(")/gi, '$1***REDACTED***$2')
    .replace(/(token=)[^&\s"']+/gi, '$1***REDACTED***')
    .replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]+/gi, '$1***REDACTED***')
}

export function addLog(level, message) {
  const line = `[${localTs()}] [${level}] ${clamp(sanitizeSensitiveText(message), 2200)}`
  logs.push(line)
  if (logs.length > MAX_LINES) logs.splice(0, logs.length - MAX_LINES)
  scheduleFlush()
}
const logInfo = (m) => addLog('info', m)
const logWarn = (m) => addLog('warn', m)
const logError = (m) => addLog('error', m)

function safeSrc(el) {
  let src = el.currentSrc || el.src || ''
  if (!src) return '(no src)'
  if (src.startsWith('data:')) return src.slice(0, 40) + '…(data URI)'
  return clamp(src, 500)
}

const mediaHooked = new WeakSet()
function hookMedia(el) {
  if (!el || mediaHooked.has(el)) return
  mediaHooked.add(el)
  const events = ['loadstart', 'loadedmetadata', 'durationchange', 'canplay', 'canplaythrough', 'playing', 'pause', 'waiting', 'stalled', 'seeking', 'seeked', 'ended', 'error', 'abort', 'emptied', 'suspend']
  const verbose = new Set(['loadstart', 'loadedmetadata', 'durationchange', 'canplay', 'playing', 'pause', 'waiting', 'stalled', 'ended', 'error', 'abort', 'emptied'])
  for (const ev of events) {
    el.addEventListener(ev, () => {
      if (!verbose.has(ev)) return
      let extra = ''
      if (ev === 'error' && el.error) extra = ` error.code=${el.error.code} error.message=${el.error.message || ''}`
      if (ev === 'loadedmetadata' || ev === 'durationchange' || ev === 'error') {
        let dur = 'NaN'
        try { dur = Number.isFinite(el.duration) ? el.duration.toFixed(2) : String(el.duration) } catch (_) {}
        extra += ` duration=${dur}`
      }
      let t = 0
      try { t = Number(el.currentTime) || 0 } catch (_) {}
      addLog(ev === 'error' ? 'error' : 'info', `[media] event=${ev}${extra} currentTime=${t.toFixed(2)} readyState=${el.readyState} networkState=${el.networkState} paused=${el.paused} src=${safeSrc(el)}`)
    }, true)
  }
}

function patchMedia() {
  if (typeof HTMLMediaElement === 'undefined' || !HTMLMediaElement.prototype) return
  const origPlay = HTMLMediaElement.prototype.play
  if (origPlay && !origPlay.__lingyinPatched) {
    const patched = function (...args) {
      hookMedia(this)
      logInfo(`[media] play() called readyState=${this.readyState} networkState=${this.networkState} paused=${this.paused} src=${safeSrc(this)}`)
      let p
      try { p = origPlay.apply(this, args) } catch (e) { logError(`[media] play() threw ${fmtArg(e)} src=${safeSrc(this)}`); throw e }
      if (p && typeof p.then === 'function') {
        p.then(() => logInfo(`[media] play() resolved src=${safeSrc(this)}`)).catch((err) => logError(`[media] play() rejected name=${err && err.name} message=${err && err.message} src=${safeSrc(this)}`))
      }
      return p
    }
    patched.__lingyinPatched = true
    HTMLMediaElement.prototype.play = patched
  }
  // 也监听当前已存在的 media（若有）
  try { document.querySelectorAll('audio,video').forEach(hookMedia) } catch (_) {}
}

function patchConsole() {
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    const orig = console[level] && console[level].bind(console)
    if (!orig) continue
    console[level] = (...args) => {
      try {
        if (!(typeof args[0] === 'string' && args[0].startsWith('[LogExport]'))) {
          addLog(level === 'debug' ? 'debug' : level, args.map(fmtArg).join(' '))
        }
      } catch (_) {}
      return orig(...args)
    }
  }
}

function installGlobalHandlers() {
  window.addEventListener('error', (e) => {
    try {
      if (e && e.target && e.target !== window && (e.target.src || e.target.href)) {
        addLog('error', `[resource.error] <${e.target.tagName}> ${safeSrc(e.target)}`)
        return
      }
      addLog('error', `[window.error] ${e.message || e.error || ''} @ ${e.filename || ''}:${e.lineno || 0}:${e.colno || 0} ${e.error && e.error.stack ? clamp(e.error.stack, 900) : ''}`)
    } catch (_) {}
  }, true)
  window.addEventListener('unhandledrejection', (e) => {
    try { addLog('error', `[unhandledrejection] ${fmtArg(e.reason)}`) } catch (_) {}
  })
  window.addEventListener('pagehide', flushLogs)
  document.addEventListener('visibilitychange', () => {
    addLog('info', `[app] visibility=${document.visibilityState}`)
    if (document.visibilityState === 'hidden') flushLogs()
  })
  window.addEventListener('online', () => logInfo('[network] online'))
  window.addEventListener('offline', () => logWarn('[network] offline'))
}

export function installLogger() {
  if (installed) return
  installed = true
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    if (Array.isArray(saved)) logs = saved.slice(-PERSIST_LINES).map(String)
  } catch (_) {}
  const bootLine = `[${localTs()}] [info] ===== 应用启动 ===== platform=${Capacitor.getPlatform()} url=${location.href} ua=${navigator.userAgent}`
  logs.push(bootLine)
  if (logs.length > MAX_LINES) logs.splice(0, logs.length - MAX_LINES)
  patchConsole()
  patchMedia()
  installGlobalHandlers()
  logInfo(`[Logger] 日志系统启动（已载入历史 ${logs.length - 1} 条）`)
  window.__lingyinAddLog = addLog
  window.__lingyinExportLogs = exportDiagnosticLogs
  window.__lingyinCopyLogs = buildDiagnosticText
}

async function buildHeaderLines() {
  const out = []
  out.push('==== 聆音手机版诊断日志 ====')
  out.push(`导出时间: ${localTs()}`)
  try { out.push(`App 版本: ${await window.electronAPI?.getAppVersion?.() || 'unknown'}`) } catch (_) { out.push('App 版本: unknown') }
  out.push(`平台: ${Capacitor.getPlatform()} | isNative=${Capacitor.isNativePlatform()}`)
  out.push(`User-Agent: ${navigator.userAgent}`)
  try {
    out.push(`屏幕: CSS视口=${innerWidth}x${innerHeight} dpr=${devicePixelRatio} screen=${screen.width}x${screen.height} 方向=${matchMedia('(orientation: landscape)').matches ? 'landscape' : 'portrait'} hoverNone=${matchMedia('(hover: none), (pointer: coarse)').matches}`)
  } catch (_) {}
  try {
    const conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection
    out.push(`网络(WebView): online=${navigator.onLine}` + (conn ? ` effectiveType=${conn.effectiveType} downlink=${conn.downlink} rtt=${conn.rtt} saveData=${conn.saveData}` : ''))
  } catch (_) {}
  try {
    const info = await Native.getInfo()
    const safeInfo = info ? { ...info, token: info.token ? '***REDACTED***' : '' } : info
    out.push(`原生信息: ${JSON.stringify(safeInfo)}`)
  } catch (e) { out.push(`原生信息获取失败: ${fmtArg(e)}`) }
  try {
    const diag = await Native.networkDiag()
    out.push(`原生网络列表(networkDiag): ${JSON.stringify(diag)}`)
  } catch (e) { out.push(`networkDiag 不可用: ${fmtArg(e)}`) }
  try {
    const works = await window.electronAPI?.dbGetAllWorks?.()
    if (Array.isArray(works)) {
      const totalAudios = works.reduce((s, w) => s + (Number(w.audioCount) || (Array.isArray(w.files) ? w.files.length : 0)), 0)
      out.push(`数据库: 作品数=${works.length} 音频总数=${totalAudios}`)
      works.slice(0, 15).forEach((w, i) => {
        out.push(`  work[${i}] title=${clamp(w.title || w.folderName || '', 80)} rj=${w.rjCode || ''} folderPath=${w.folderPath || w.path || ''} audioCount=${w.audioCount ?? ''} pathMissing=${w.pathMissing ?? ''}`)
      })
      if (works.length > 15) out.push(`  …其余 ${works.length - 15} 个作品省略`)
    }
  } catch (e) { out.push(`数据库信息获取失败: ${fmtArg(e)}`) }
  try {
    const keys = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (/lingyin-db|settings|volume|theme|play/i.test(k || '')) {
        const v = sanitizeSensitiveText(localStorage.getItem(k) || '')
        keys.push(`${k}=${v && v.length > 260 ? v.slice(0, 260) + '…' : v}`)
      }
    }
    if (keys.length) out.push(`localStorage 摘要: ${keys.join(' | ')}`)
  } catch (_) {}
  try {
    const activeNav = document.querySelector('.left-nav-bar .nav-item.active')?.textContent?.trim()
    out.push(`当前页面: ${location.href} | visibility=${document.visibilityState} | activeNav=${activeNav || ''} | settingsOpen=${!!document.querySelector('.settings-modal')}`)
    const audioEls = [...document.querySelectorAll('audio')]
    out.push(`DOM audio 元素: ${audioEls.length}` + audioEls.map((a, i) => ` [${i}] paused=${a.paused} readyState=${a.readyState} networkState=${a.networkState} error=${a.error ? a.error.code + ':' + a.error.message : ''} t=${Number(a.currentTime).toFixed(1)} d=${a.duration} src=${safeSrc(a)}`).join(''))
  } catch (_) {}
  try {
    out.push(`性能摘要: ${JSON.stringify(buildPerfSummary())}`)
  } catch (_) {}
  return out
}

// 轻量性能摘要（只读采样，不影响任何界面/功能）：随诊断日志一起导出，便于真机前后对比
function buildPerfSummary() {
  const summary = {}
  try {
    const nav = performance.getEntriesByType?.('navigation')?.[0]
    if (nav) {
      summary.nav = {
        responseEndMs: Math.round(nav.responseEnd || 0),
        dclMs: Math.round(nav.domContentLoadedEventEnd || 0),
        loadMs: Math.round(nav.loadEventEnd || 0),
        durationMs: Math.round(nav.duration || 0),
      }
    }
    const paints = performance.getEntriesByType?.('paint') || []
    if (paints.length) {
      summary.paint = {}
      paints.forEach((p) => { summary.paint[p.name] = Math.round(p.startTime || 0) })
    }
    const resources = performance.getEntriesByType?.('resource') || []
    summary.resources = resources
      .filter((r) => /\.(js|css|woff2?)(\?|$)/i.test(r.name || ''))
      .slice(0, 12)
      .map((r) => ({ name: String(r.name).split('/').pop().slice(0, 60), startMs: Math.round(r.startTime || 0), durMs: Math.round(r.duration || 0) }))
    if (performance.memory) {
      summary.jsHeapMB = {
        used: Math.round(performance.memory.usedJSHeapSize / 104857.6) / 10,
        total: Math.round(performance.memory.totalJSHeapSize / 104857.6) / 10,
      }
    }
    summary.domNodes = document.getElementsByTagName('*').length
  } catch (_) {}
  summary.logger = { flushCount, lastFlushMs: Math.round(lastFlushMs * 10) / 10, lastFlushBytes }
  summary.app = (typeof window !== 'undefined' && window.__lingyinPerf) ? window.__lingyinPerf : {}
  return summary
}

async function buildDiagnosticText() {
  flushLogs()
  let nativeLines = []
  try {
    const res = await Native.getLogs()
    nativeLines = Array.isArray(res?.lines) ? res.lines : []
  } catch (e) {
    nativeLines = [`(Native.getLogs 不可用: ${fmtArg(e)}；可能是旧版原生插件)`]
  }
  const header = await buildHeaderLines()
  return header.join('\n') + '\n\n==== 运行日志（JS / 界面 / 播放器）====\n' + logs.join('\n') +
    '\n\n==== 原生日志（LingyinNative：CDN/DoH/代理/本地文件服务/下载）====\n' + (nativeLines.length ? nativeLines.join('\n') : '(空)') +
    '\n\n==== 日志结束 ====\n'
}

export async function exportDiagnosticLogs() {
  addLog('info', '[Logger] 用户触发导出诊断日志')
  flushLogs()
  let text = ''
  try { text = await buildDiagnosticText() } catch (e) { text = '构建日志失败: ' + fmtArg(e) + '\n' + logs.join('\n') }
  const fileName = `lingyin-log-${stampFileName()}.txt`
  try {
    const res = await Native.saveText({ fileName, content: text, subDir: 'Logs' })
    const path = res?.path || ''
    addLog('info', `[Logger] 日志已保存: ${path}`)
    flushLogs()
    return { path, name: res?.name || fileName, text, error: '' }
  } catch (e) {
    addLog('error', `[Logger] 日志保存失败: ${fmtArg(e)}`)
    flushLogs()
    return { path: '', name: fileName, text, error: String(e?.message || e) }
  }
}
