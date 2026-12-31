// 聆音手机版桥接层 —— 在 Android WebView 中完整实现电脑版 preload 暴露的 window.electronAPI
// 电脑版界面代码零改动即可运行；桌面浏览器预览时自动降级（数据库用 localStorage，文件/下载不可用）。
import { Capacitor, registerPlugin } from '@capacitor/core'
import { App as CapApp } from '@capacitor/app'
import { Browser } from '@capacitor/browser'
import axios from 'axios'
import * as db from './db'
import { translateText as trText, translateBatch as trBatch, cancelTranslation as trCancel } from './translate'
import { installNativeAxiosAdapter } from './axiosAdapter'

const Native = registerPlugin('LingyinNative')
const isNative = () => Capacitor.isNativePlatform()

let nativeInfo = {
  port: 0, token: '', sdkInt: 0, allFilesGranted: false,
  versionName: '1.56.0', storageRoot: '/storage/emulated/0', downloadDir: '/storage/emulated/0/Download/Lingyin',
}
let lastPickedDir = null
const listeners = {}
let lastGrantRequestAt = 0

function emit(event, data) {
  const list = listeners[event]
  if (!list) return
  for (const cb of list.slice()) {
    try { cb(data) } catch (e) { console.error('[Bridge] listener error:', event, e) }
  }
}
function subscribe(event) {
  return (callback) => {
    if (!listeners[event]) listeners[event] = []
    listeners[event].push(callback)
    return () => {
      listeners[event] = (listeners[event] || []).filter((cb) => cb !== callback)
    }
  }
}

// ==================== 媒体 URL ====================

export function toMediaUrl(path) {
  if (!path) return path
  // 仅桌面浏览器预览用：虚拟媒体映射
  if (!isNative() && typeof window !== 'undefined' && window.__lingyinWebMedia && window.__lingyinWebMedia[path]) return window.__lingyinWebMedia[path]
  if (/^(data:|blob:|content:)/i.test(path)) return path
  if (/^https?:\/\//i.test(path)) {
    if (!nativeInfo.port) return path
    if (path.startsWith(`http://127.0.0.1:${nativeInfo.port}/`)) return path
    return `http://127.0.0.1:${nativeInfo.port}/proxy?token=${nativeInfo.token}&url=${encodeURIComponent(path)}`
  }
  if (/^file:\/\//i.test(path)) {
    try { path = decodeURIComponent(path.replace(/^file:\/\//i, '')) } catch (_) {}
  }
  if (!nativeInfo.port) return path
  return `http://127.0.0.1:${nativeInfo.port}/file?token=${nativeInfo.token}&path=${encodeURIComponent(path)}`
}

function requireAccess() {
  const now = Date.now()
  if (now - lastGrantRequestAt > 2500) {
    lastGrantRequestAt = now
    try { Native.requestAllFilesAccess() } catch (_) {}
  }
}

async function checkAccess() {
  try {
    const st = await Native.getAccessStatus()
    nativeInfo.allFilesGranted = !!st.allFilesGranted
  } catch (_) {}
  return nativeInfo.allFilesGranted
}

// ==================== 路径工具 ====================

function pathJoin(...parts) {
  return parts
    .filter((p) => p !== undefined && p !== null && p !== '')
    .map((p) => String(p))
    .join('/')
    .replace(/\/+/g, '/')
}
function pathBasename(p) {
  if (!p) return ''
  const parts = String(p).replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || ''
}
function pathDirname(p) {
  if (!p) return '.'
  const s = String(p).replace(/[\\/]+$/, '')
  const idx = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'))
  if (idx < 0) return '.'
  if (idx === 0) return '/'
  return s.slice(0, idx)
}

// ==================== 原生下载队列（对齐电脑版主进程 download:* 语义） ====================

const downloadQueue = []
const MAX_DOWNLOAD_HISTORY = 100
let activeDownloadTask = null
let taskIdCounter = 0
let nativeDownloadSeq = 0
const nativeDownloads = new Map() // nativeId -> { task, file }

function generateTaskId() {
  taskIdCounter++
  return `task_${Date.now()}_${taskIdCounter}`
}
function cloneTask(task) {
  if (!task) return null
  return {
    ...task,
    files: Array.isArray(task.files) ? task.files.map((f) => ({ ...f })) : [],
  }
}
function downloadSnapshot() {
  return {
    active: cloneTask(activeDownloadTask),
    // queue 不重复包含当前正在执行的 active 任务，同时保留已完成/失败/取消任务供查看与重试
    queue: downloadQueue
      .filter((t) => !activeDownloadTask || t.id !== activeDownloadTask.id)
      .map(cloneTask),
  }
}
function pruneDownloadHistory() {
  if (downloadQueue.length <= MAX_DOWNLOAD_HISTORY) return
  for (let i = 0; i < downloadQueue.length && downloadQueue.length > MAX_DOWNLOAD_HISTORY; i++) {
    const t = downloadQueue[i]
    if (t !== activeDownloadTask && (t.status === 'completed' || t.status === 'cancelled')) {
      downloadQueue.splice(i, 1)
      i--
    }
  }
}
function broadcastDownloadState() {
  emit('download:state', downloadSnapshot())
}

function onNativeProgress(data) {
  const entry = nativeDownloads.get(data.id)
  if (!entry) return
  const { file } = entry
  if (file.status !== 'downloading') return
  file.downloaded = data.downloaded || 0
  file.totalLength = data.total || 0
  file.progress = data.progress || 0
  file.speed = data.speed || 0
  emit('download:progress', {
    fileName: data.fileName || file.fileName,
    progress: file.progress,
    downloaded: file.downloaded,
    totalLength: file.totalLength,
    speed: file.speed,
  })
  broadcastDownloadState()
}

async function runNativeDownload(task, file, fileIndex) {
  const nativeId = `${task.id}:${fileIndex}:${++nativeDownloadSeq}`
  nativeDownloads.set(nativeId, { task, file })
  file.status = 'downloading'
  file.error = ''
  try {
    const res = await Native.downloadFile({
      id: nativeId,
      url: file.url,
      dirPath: file.savePath,
      fileName: file.fileName,
    })
    if (file.status === 'downloading') {
      file.status = 'done'
      file.progress = 100
      file.downloaded = res?.size || file.downloaded
      file.speed = 0
    }
    return res
  } catch (e) {
    const msg = e?.message || '下载失败'
    if (task._cancelRequested || msg.includes('取消') || e?.code === 'CANCELLED') {
      file.status = 'cancelled'
      file.error = '已取消'
    } else {
      file.status = 'failed'
      file.error = msg
    }
    throw e
  } finally {
    nativeDownloads.delete(nativeId)
  }
}

async function processDownloadQueue() {
  if (activeDownloadTask) return
  // 查找下一个等待中的任务，不从 downloadQueue 移除，确保完成/失败/取消后仍可查看、重试或手动清理
  const task = downloadQueue.find((t) => t.status === 'queued')
  if (!task) return

  activeDownloadTask = task
  task.status = 'downloading'
  task._cancelRequested = false
  broadcastDownloadState()

  try {
    const settings = await db.getSettings()
    const maxConcurrent = Math.max(1, Number(settings.downloadConcurrency) || 3)
    const pendingFiles = task.files.filter((f) => f.status !== 'done')

    async function downloadWorker() {
      while (pendingFiles.length > 0 && !task._cancelRequested) {
        const file = pendingFiles.shift()
        if (!file) break
        if (task._cancelRequested) { file.status = 'cancelled'; continue }
        const idx = task.files.indexOf(file)
        task.currentIndex = idx
        broadcastDownloadState()
        try {
          await runNativeDownload(task, file, idx)
        } catch (e) {
          if (file.status === 'cancelled') continue
          console.warn('[下载队列] 文件失败:', file.fileName, e?.message)
        }
        broadcastDownloadState()
      }
    }

    const concurrency = Math.min(maxConcurrent, Math.max(1, pendingFiles.length))
    await Promise.all(Array.from({ length: concurrency }, () => downloadWorker()))

    if (task._cancelRequested || task.files.some((f) => f.status === 'cancelled')) {
      task.status = 'cancelled'
      task.completedAt = Date.now()
      task.files.forEach((f) => { if (f.status === 'pending') f.status = 'cancelled' })
    } else {
      const allDone = task.files.every((f) => f.status === 'done')
      const anyFailed = task.files.some((f) => f.status === 'failed')
      if (allDone) {
        task.status = 'completed'
        task.completedAt = Date.now()
        emit('download:taskComplete', {
          taskId: task.id,
          workTitle: task.workTitle,
          workCover: task.workCover,
          saveDir: task.saveDir,
          workFolder: task.workFolder,
          rjCode: task.rjCode,
          workCircle: task.workCircle,
          workVAs: task.workVAs,
          workTags: task.workTags,
        })
      } else if (anyFailed) {
        task.status = 'failed'
        task.completedAt = Date.now()
        emit('download:taskFailed', {
          taskId: task.id,
          workTitle: task.workTitle,
          failedCount: task.files.filter((f) => f.status === 'failed').length,
        })
      } else {
        task.status = 'failed'
        task.completedAt = Date.now()
      }
    }
  } catch (e) {
    task.status = 'failed'
    task.completedAt = Date.now()
    console.error('[下载队列] 任务出错:', task.workTitle, e?.message)
  }

  activeDownloadTask = null
  pruneDownloadHistory()
  broadcastDownloadState()
  setTimeout(() => { processDownloadQueue() }, 0)
}

function sanitizeName(name, fallback = 'download') {
  const s = String(name || fallback).trim().replace(/[\\/:*?"<>|]/g, '_').replace(/^\.+/, '')
  return s || fallback
}

const downloadAPI = {
  downloadAddTask: async ({ work = {}, files = [], saveDir } = {}) => {
    if (!isNative()) throw new Error('下载仅在手机端可用')
    const baseDir = saveDir || nativeInfo.downloadDir
    const workFolder = sanitizeName(work.rjCode || (work.onlineId ? `RJ${work.onlineId}` : work.title || 'download'))
    const taskFiles = files.map((f) => {
      const sub = f.path ? `${baseDir}/${workFolder}/${String(f.path).replace(/\\/g, '/')}` : `${baseDir}/${workFolder}`
      return {
        url: f.url,
        fileName: sanitizeName(f.title || f.fileName || 'audio', 'audio'),
        savePath: sub,
        size: f.size || 0,
        status: 'pending',
        progress: 0,
        downloaded: 0,
        totalLength: 0,
        speed: 0,
        error: '',
      }
    })
    const taskId = generateTaskId()
    const task = {
      id: taskId,
      workId: work.id || work.onlineId || '',
      workTitle: work.title || '',
      workCover: work.cover || '',
      rjCode: work.rjCode || '',
      workCircle: work.circle || '',
      workVAs: Array.isArray(work.vas) ? work.vas : [],
      workTags: Array.isArray(work.tags) ? work.tags : [],
      saveDir: baseDir,
      workFolder,
      files: taskFiles,
      status: 'queued',
      currentIndex: 0,
      createdAt: Date.now(),
      completedAt: null,
    }
    downloadQueue.push(task)
    broadcastDownloadState()
    processDownloadQueue()
    return taskId
  },
  downloadGetState: async () => downloadSnapshot(),
  downloadCancelTask: async (taskId) => {
    if (activeDownloadTask && activeDownloadTask.id === taskId) {
      activeDownloadTask._cancelRequested = true
      for (const [nativeId, entry] of nativeDownloads.entries()) {
        if (entry.task.id === taskId) {
          try { await Native.cancelDownload({ id: nativeId }) } catch (_) {}
        }
      }
      return true
    }
    const idx = downloadQueue.findIndex((t) => t.id === taskId)
    if (idx >= 0) {
      const task = downloadQueue[idx]
      task.status = 'cancelled'
      task.files.forEach((f) => { if (f.status === 'pending') f.status = 'cancelled' })
      downloadQueue.splice(idx, 1)
      broadcastDownloadState()
      return true
    }
    return false
  },
  downloadRemoveTask: async (taskId) => {
    const idx = downloadQueue.findIndex((t) => t.id === taskId)
    if (idx >= 0) {
      downloadQueue.splice(idx, 1)
      broadcastDownloadState()
      return true
    }
    return false
  },
  downloadClearCompleted: async () => {
    for (let i = downloadQueue.length - 1; i >= 0; i--) {
      const t = downloadQueue[i]
      if (t.status === 'completed' || t.status === 'failed' || t.status === 'cancelled') downloadQueue.splice(i, 1)
    }
    broadcastDownloadState()
    return true
  },
  downloadRetryTask: async (taskId) => {
    if (activeDownloadTask && activeDownloadTask.id === taskId) return false
    const task = downloadQueue.find((t) => t.id === taskId)
    if (!task || task.status !== 'failed') return false
    task.files.forEach((f) => {
      if (f.status === 'failed') {
        f.status = 'pending'; f.progress = 0; f.downloaded = 0; f.speed = 0; f.error = ''
      }
    })
    task.status = 'queued'
    task.completedAt = null
    task.currentIndex = 0
    broadcastDownloadState()
    processDownloadQueue()
    return true
  },
  downloadRetryFile: async (taskId, fileIndex) => {
    const task = downloadQueue.find((t) => t.id === taskId)
    if (!task || !task.files[fileIndex]) return false
    const file = task.files[fileIndex]
    if (file.status !== 'failed') return false
    file.status = 'pending'; file.progress = 0; file.downloaded = 0; file.speed = 0; file.error = ''
    if (task.status === 'failed') { task.status = 'queued'; task.completedAt = null }
    broadcastDownloadState()
    if (!activeDownloadTask) processDownloadQueue()
    return true
  },
}

// ==================== ASMR-One / DLsite 网络接口 ====================

const ASMR_API_BASE = 'https://api.asmr-200.com/api'
const ASMR_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Referer': 'https://asmr.one/',
  'Origin': 'https://asmr.one',
  'Accept': 'application/json, text/plain, */*',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
}

async function asmrGet(url, retries = 3) {
  let lastError = null
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const res = await axios.get(url, { headers: ASMR_HEADERS, timeout: 20000 })
      return res
    } catch (e) {
      lastError = e
      const status = e?.response?.status
      const retryable = !e.response || status >= 500 || status === 429 || e.code === 'ECONNABORTED' || e.code === 'ERR_NETWORK'
      if (!retryable || attempt >= retries - 1) break
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)))
    }
  }
  throw lastError || new Error('网络请求失败')
}

const DL_HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  'Accept-Language': 'ja-JP,ja;q=0.9,zh-CN;q=0.8,zh;q=0.7,en;q=0.6',
}
const DLSITE_BASE = 'https://www.dlsite.com'
const DLSITE_SEARCH = 'https://www.dlsite.com/maniax/fsr/=/language/jp/sex_category%5B0%5D/male/keyword/'
const DLSITE_DETAIL = 'https://www.dlsite.com/maniax/work/=/product_id/'

// 使用 WebView / 浏览器原生 DOMParser 解析 DLsite HTML，彻底移除 277KB cheerio 依赖
function parseHtmlDoc(html) {
  if (typeof DOMParser !== 'undefined') {
    return new DOMParser().parseFromString(String(html || ''), 'text/html')
  }
  return null
}

function extractRJCode(text) {
  if (!text) return null
  const m = String(text).match(/[Rr][Jj]\s*(\d{3,8})/)
  return m ? 'RJ' + m[1] : null
}

async function dlsiteFetch(url, retries = 2) {
  let lastError = null
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const res = await axios.get(url, { headers: DL_HEADERS, timeout: 25000, validateStatus: (s) => s < 500 })
      if (res.status >= 400) throw new Error(`HTTP ${res.status}`)
      return res
    } catch (e) {
      lastError = e
      if (attempt < retries - 1) await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
    }
  }
  throw lastError
}

async function dlsiteSearch(query) {
  try {
    const rj = extractRJCode(query)
    if (rj) {
      const detail = await dlsiteGetDetail(rj)
      if (detail) return [detail]
    }
    const url = DLSITE_SEARCH + encodeURIComponent(query) + '/.html'
    const response = await dlsiteFetch(url)
    const doc = parseHtmlDoc(response.data)
    if (!doc) return []
    const results = []
    const boxes = doc.querySelectorAll('.search_result_img_box')
    for (let i = 0; i < boxes.length && results.length < 10; i++) {
      const box = boxes[i]
      const linkEl = box.querySelector('a')
      const imgEl = box.querySelector('img')
      const link = linkEl?.getAttribute('href') || ''
      const img = imgEl?.getAttribute('src') || imgEl?.getAttribute('data-src') || ''
      const title = imgEl?.getAttribute('alt') || ''
      const m = link.match(/(RJ\d+)/)
      if (m) {
        results.push({
          rjCode: m[1],
          title,
          cover: img.startsWith('//') ? 'https:' + img : img,
          url: link.startsWith('http') ? link : DLSITE_BASE + link,
        })
      }
    }
    return results
  } catch (e) {
    console.warn('[DLsite] 搜索失败:', e?.message)
    return []
  }
}

async function dlsiteGetDetail(rjCode) {
  try {
    const url = DLSITE_DETAIL + rjCode + '.html'
    const response = await dlsiteFetch(url)
    const doc = parseHtmlDoc(response.data)
    if (!doc) return null
    const title = (doc.querySelector('h1#work_name')?.textContent || '').trim()
    const cover = doc.querySelector('meta[property="og:image"]')?.getAttribute('content') || ''
    let rating = 0
    const ratingEl = doc.querySelector('.rating_total strong')
    if (ratingEl) rating = parseFloat((ratingEl.textContent || '').trim()) || 0
    const tags = []
    doc.querySelectorAll('a[href*="/genre/"]').forEach((el) => {
      const tag = (el.textContent || '').trim()
      if (tag && tags.length < 20 && !tags.includes(tag)) tags.push(tag)
    })
    const cvs = []
    doc.querySelectorAll('th').forEach((th) => {
      const txt = (th.textContent || '').trim()
      if (txt.includes('声優') || txt.includes('声优')) {
        const td = th.nextElementSibling
        if (td) {
          td.querySelectorAll('a').forEach((a) => {
            const cv = (a.textContent || '').trim()
            if (cv && !cvs.includes(cv)) cvs.push(cv)
          })
        }
      }
    })
    if (cvs.length === 0) {
      doc.querySelectorAll('.work_outline td a[href*="voice_by"]').forEach((a) => {
        const cv = (a.textContent || '').trim()
        if (cv && !cvs.includes(cv)) cvs.push(cv)
      })
    }
    const circle = (doc.querySelector('span.maker_name a')?.textContent || '').trim()
    const description = (doc.querySelector('.work_parts_container')?.textContent || '').trim().slice(0, 500)
    return {
      rjCode, title,
      cover: cover.startsWith('//') ? 'https:' + cover : cover,
      rating, tags, cvs, circle, description, url,
    }
  } catch (e) {
    console.warn('[DLsite] 详情失败:', rjCode, e?.message)
    return null
  }
}

function normalizeTracks(data) {
  if (Array.isArray(data)) return data
  if (data && Array.isArray(data.tracks)) return data.tracks
  if (data && Array.isArray(data.data)) return data.data
  if (data && Array.isArray(data.list)) return data.list
  if (data && typeof data === 'object') {
    const keys = Object.keys(data)
    if (keys.length > 0 && keys.every((k) => /^\d+$/.test(k))) return keys.map((k) => data[k])
  }
  throw new Error('曲目数据格式异常')
}

// ==================== 备份 / 同步 ====================

async function pickFilesInternal(multiple) {
  if (!isNative()) return []
  try {
    const res = await Native.pickFiles({ multiple: !!multiple })
    return Array.isArray(res?.files) ? res.files : []
  } catch (e) {
    console.warn('[Bridge] 选择文件失败:', e?.message)
    return []
  }
}

let scrapeRunning = false
let scrapeStopped = false

async function mediaSyncLibrary() {
  if (!isNative()) return { totalWorks: 0, updatedCount: 0, missingCount: 0 }
  let scanner
  try { scanner = await import('../utils/scanner') } catch (_) { return { totalWorks: 0, updatedCount: 0, missingCount: 0 } }
  const works = await db.getAllWorks()
  let updatedCount = 0
  let missingCount = 0
  for (const work of works) {
    if (!work || work.isOnline || !work.folderPath) continue
    try {
      const exists = await Native.exists({ path: work.folderPath }).then((r) => !!r?.exists).catch(() => false)
      if (!exists) {
        missingCount++
        if (!work.pathMissing) { await db.updateWork(work.id, { pathMissing: true }); updatedCount++ }
        continue
      }
      const scan = await scanner.scanFolder(work.folderPath)
      if (!scan || !Array.isArray(scan.audioFiles) || scan.audioFiles.length === 0) {
        if (!work.pathMissing) { await db.updateWork(work.id, { pathMissing: false }); }
        continue
      }
      const prevCount = work.audioCount || 0
      const prevFiles = JSON.stringify((work.audioFiles || []).map((f) => [f.name, f.size, f.mtime]))
      const nextFiles = JSON.stringify(scan.audioFiles.map((f) => [f.name, f.size, f.mtime]))
      if (work.pathMissing || prevCount !== scan.audioFiles.length || prevFiles !== nextFiles) {
        await db.updateWork(work.id, {
          audioFiles: scan.audioFiles,
          audioCount: scan.audioFiles.length,
          audioIndexUpdatedAt: Date.now(),
          pathMissing: false,
        })
        updatedCount++
      }
    } catch (e) {
      console.warn('[媒体同步] 跳过作品:', work.title, e?.message)
    }
  }
  return { totalWorks: works.filter((w) => w && !w.isOnline).length, updatedCount, missingCount }
}

async function mediaSyncStartAutoScrape() {
  const works = await db.getAllWorks()
  const targets = works.filter((w) => w && !w.isOnline && w.rjCode && (!w.cover || !w.description || !(w.cvs && w.cvs.length)))
  if (targets.length === 0) return { updated: 0, failed: 0, message: '所有本地作品元数据均已完整，无需刮削' }
  scrapeRunning = true
  scrapeStopped = false
  let updated = 0, failed = 0
  let index = 0
  for (const work of targets) {
    if (scrapeStopped) break
    index++
    emit('mediaSync:scrapeProgress', { current: index, total: targets.length, title: work.title, status: 'scraping' })
    try {
      const detail = await dlsiteGetDetail(work.rjCode)
      if (detail && (detail.title || detail.cover)) {
        await db.updateWork(work.id, {
          title: detail.title || work.title,
          cover: detail.cover || work.cover,
          rating: detail.rating || work.rating,
          tags: detail.tags && detail.tags.length ? detail.tags : work.tags,
          cvs: detail.cvs && detail.cvs.length ? detail.cvs : work.cvs,
          circle: detail.circle || work.circle,
          description: detail.description || work.description,
        })
        updated++
      } else {
        failed++
      }
    } catch (_) { failed++ }
    await new Promise((r) => setTimeout(r, 300))
  }
  scrapeRunning = false
  emit('mediaSync:scrapeProgress', { current: targets.length, total: targets.length, status: 'done', updated, failed })
  return { updated, failed }
}

// ==================== 在线翻译包装 ====================

async function buildTranslateOptions(engine, override) {
  const settings = await db.getSettings().catch(() => ({}))
  const extra = {}
  if (engine === 'ai') {
    if (override && override.baseUrl) {
      extra.aiConfig = {
        ...override,
        useProxy: override.useProxy !== undefined ? override.useProxy : false,
      }
    } else {
      extra.aiConfig = {
        baseUrl: settings.aiTranslateBaseUrl,
        apiKey: settings.aiTranslateApiKey,
        model: settings.aiTranslateModel,
        useProxy: false,
      }
    }
  }
  return extra
}

// ==================== 统一 API 对象 ====================

export const mobileAPI = {
  // ----- 数据库 -----
  dbGetAllWorks: () => db.getAllWorks(),
  dbAddWork: (work) => db.addWork(work),
  dbAddWorks: (works) => db.addWorks(works),
  dbUpdateWork: (id, data) => db.updateWork(id, data),
  dbSetWorksAudioFiles: (entries) => db.setWorksAudioFiles(entries),
  dbDeleteWork: (id) => db.deleteWork(id),
  dbGetProgress: (workId, audioFile) => db.getProgress(workId, audioFile),
  dbGetWorkProgress: (workId) => db.getWorkProgress(workId),
  dbGetAllWorksProgress: () => db.getAllWorksProgress(),
  dbSaveProgress: (workId, audioFile, progress) => db.saveProgress(workId, audioFile, progress),
  dbGetSubtitle: (workId, audioFile) => db.getSubtitle(workId, audioFile),
  dbSaveSubtitle: (workId, audioFile, subtitleData) => db.saveSubtitle(workId, audioFile, subtitleData),
  dbGetSettings: () => db.getSettings(),
  dbSaveSettings: (settings) => db.saveSettings(settings),
  dbAppendHistory: (entry) => db.appendHistory(entry),
  dbGetUsageStats: (opts) => db.getUsageStats(opts),
  dbGetAllHistory: () => db.getAllHistory(),
  dbExportHistoryCSV: (opts) => db.exportHistoryCSV(opts),
  dbExportHistoryJSON: (opts) => db.exportHistoryJSON(opts),
  dbGetRecentWorks: (limit) => db.getRecentWorks(limit),
  dbGetLastPlayedAudio: () => db.getLastPlayedAudio(),
  dbDeleteHistoryByWorkId: (workId) => db.deleteHistoryByWorkId(workId),
  dbClearAllHistory: () => db.clearAllHistory(),

  // ----- 播放列表 / 智能播放列表 -----
  playlistGetAll: () => db.getAllPlaylists(),
  playlistCreate: (name) => db.createPlaylist(name),
  playlistRename: (id, name) => db.renamePlaylist(id, name),
  playlistDelete: (id) => db.deletePlaylist(id),
  playlistAddItem: (id, item) => db.addPlaylistItem(id, item),
  playlistRemoveItem: (id, itemId) => db.removePlaylistItem(id, itemId),
  playlistReorderItems: (id, itemIds) => db.reorderPlaylistItems(id, itemIds),
  playlistClear: (id) => db.clearPlaylist(id),
  smartPlaylistGetAll: () => db.getSmartPlaylists(),
  smartPlaylistGetItems: (smartId, limit) => db.getSmartPlaylistItems(smartId, limit),

  // ----- 日志 -----
  logInfo: (msg, ...args) => console.log('[INFO]', msg, ...args),
  logWarn: (msg, ...args) => console.warn('[WARN]', msg, ...args),
  logError: (msg, ...args) => console.error('[ERROR]', msg, ...args),
  getLogPath: () => '',
  getLogDir: () => '',
  openLogFolder: () => '',

  // ----- 文件系统 -----
  openDirectory: async () => {
    if (!isNative()) return null
    if (!(await checkAccess())) {
      requireAccess()
      return null
    }
    try {
      const res = await Native.pickDirectory({ startPath: lastPickedDir || nativeInfo.storageRoot })
      if (res?.path) { lastPickedDir = res.path; return res.path }
    } catch (e) {
      if (e?.code === 'NO_ACCESS' || String(e?.message || '').includes('NO_ACCESS')) requireAccess()
    }
    return null
  },
  readDir: async (dirPath) => {
    if (!isNative()) {
      const wf = typeof window !== 'undefined' ? window.__lingyinWebFS : null
      if (wf && wf[dirPath]) return wf[dirPath].map((f) => ({ ...f, mtime: new Date(f.mtime || Date.now()) }))
      return []
    }
    try {
      const res = await Native.listDir({ path: dirPath })
      return (res?.files || []).map((f) => ({
        name: f.name, isDirectory: !!f.isDirectory, path: f.path, size: f.size || 0, mtime: new Date(f.mtime || 0),
      }))
    } catch (e) {
      return []
    }
  },
  // 原生单次递归目录扫描（一次跨桥同时返回音频、字幕、台本、画集图片，消除 3 次重复递归扫盘）
  scanWorkDir: async (dirPath) => {
    if (!isNative() || !dirPath) return null
    try {
      const res = await Native.scanWorkDir({ path: dirPath })
      if (!res || !Array.isArray(res.audioFiles)) return null
      const mapItem = (f) => ({
        name: f.name,
        path: f.path,
        relativePath: f.relativePath || f.name,
        isDirectory: false,
        size: f.size || 0,
        mtime: new Date(f.mtime || 0),
      })
      return {
        audioFiles: res.audioFiles.map(mapItem),
        subtitleFiles: (res.subtitleFiles || []).map(mapItem),
        scriptFiles: (res.scriptFiles || []).map(mapItem),
        imageFiles: (res.imageFiles || []).map(mapItem),
      }
    } catch (_) {
      return null
    }
  },
  readFile: async (filePath, encoding = 'utf-8') => {
    // 在线字幕/台本（asmr.one tracks 的 text 轨道）：API 文本流用原生 axios 读取（遵循系统 VPN/代理）
    if (typeof filePath === 'string' && /^https?:\/\//i.test(filePath)) {
      try {
        const res = await axios.get(filePath, {
          headers: ASMR_HEADERS,
          timeout: 25000,
          responseType: 'text',
          transformResponse: [(d) => d],
        })
        const d = res.data
        if (typeof d === 'string') return d.replace(/^\uFEFF/, '')
        return d == null ? null : JSON.stringify(d)
      } catch (e) {
        // CDN 域名回退：经本地 /proxy 直连客户端（原始 SSLSocket + DoH 真实 IP）
        try {
          if (/kiko-play-niptan\.one|kikoplayninjas\.one|afdacdn\./i.test(filePath)) {
            const r = await fetch(toMediaUrl(filePath))
            if (r.ok) return await r.text()
          }
        } catch (_) {}
        console.warn('[Bridge] readFile(URL) 失败:', filePath, e?.message)
        return null
      }
    }
    if (!isNative()) {
      const wm = typeof window !== 'undefined' ? window.__lingyinWebFiles : null
      return wm && wm[filePath] !== undefined ? wm[filePath] : null
    }
    try {
      const res = await Native.readText({ path: filePath, encoding })
      return res?.content ?? null
    } catch (e) {
      console.warn('[Bridge] readFile 失败:', filePath, e?.message)
      return null
    }
  },
  grantReadAccess: (paths) => (Array.isArray(paths) ? paths.length : 1),
  fileExists: async (filePath) => {
    if (!isNative()) return !!(typeof window !== 'undefined' && window.__lingyinWebFS && window.__lingyinWebFS[filePath])
    try {
      const res = await Native.exists({ path: filePath })
      return !!res?.exists
    } catch (_) { return false }
  },
  stat: async (filePath) => {
    if (!isNative()) {
      const wf = typeof window !== 'undefined' ? window.__lingyinWebFS : null
      if (wf && wf[filePath]) { const sz = (wf[filePath] || []).reduce((s, x) => s + ((x.size || 0) / 1048576), 0); return { size: sz, mtime: new Date(), isDirectory: true } }
      return null
    }
    try {
      const res = await Native.stat({ path: filePath })
      if (!res) return null
      return { size: res.size, mtime: new Date(res.mtime), isDirectory: !!res.isDirectory }
    } catch (_) { return null }
  },
  pathJoin: (...parts) => pathJoin(...parts),
  pathBasename: (p) => pathBasename(p),
  pathDirname: (p) => pathDirname(p),
  getAppPath: (name) => (name === 'downloads' ? nativeInfo.downloadDir : nativeInfo.storageRoot),
  readAudioBuffer: async (filePath) => {
    if (!filePath) return null
    // 在线音频禁止整段拉取：之前这里会把整首在线音频经本地 /proxy 再下载一遍用于波形解码，
    // 与正在流式播放的 <audio> 抢带宽，且 WaveSurfer 重新 load 会扰动 currentTime 导致字幕错位。
    if (/^https?:\/\//i.test(filePath)) return null
    try {
      const url = toMediaUrl(filePath)
      const res = await fetch(url)
      if (!res.ok) return null
      return await res.arrayBuffer()
    } catch (e) {
      console.warn('[Bridge] readAudioBuffer 失败:', e?.message)
      return null
    }
  },
  getAudioDuration: async (filePath) => {
    if (!isNative()) return 0
    try {
      const res = await Native.getDuration({ path: filePath })
      return Number(res?.duration) || 0
    } catch (_) { return 0 }
  },
  openSubtitleFile: async () => {
    const files = await pickFilesInternal(true)
    return files.map((f) => ({ name: f.name, path: f.path, isDirectory: false, size: f.size || 0 }))
  },
  openExternal: async (url) => {
    try {
      const parsed = new URL(url)
      if (!['http:', 'https:'].includes(parsed.protocol)) return false
      await Browser.open({ url })
      return true
    } catch (_) { return false }
  },

  // ----- DLsite / ASMR-One -----
  dlsiteSearch: (query) => dlsiteSearch(query),
  dlsiteGetDetail: (rjCode) => dlsiteGetDetail(rjCode),
  asmrOneGetWorks: async (params = {}) => {
    const { page = 1, pageSize = 20, order = 'create_date', sort = 'desc', subtitle = 0, keyword = '', ...rest } = params
    let url
    if (keyword) {
      url = `${ASMR_API_BASE}/search/${encodeURIComponent(keyword)}?order=${order}&sort=${sort}&page=${page}&pageSize=${pageSize}&subtitle=${subtitle}&includeTranslationWorks=true`
    } else {
      const extra = Object.keys(rest).filter((k) => rest[k] !== undefined && rest[k] !== null && rest[k] !== '').map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(rest[k])}`).join('&')
      url = `${ASMR_API_BASE}/works?order=${order}&sort=${sort}&page=${page}&pageSize=${pageSize}&subtitle=${subtitle}${extra ? '&' + extra : ''}`
    }
    const res = await asmrGet(url)
    let data = res.data
    if (typeof data === 'string') { try { data = JSON.parse(data) } catch (_) {} }
    return {
      works: data?.works || [],
      pagination: data?.pagination || { currentPage: page, pageSize, totalCount: 0 },
    }
  },
  asmrOneGetWorkInfo: async (workId) => {
    const res = await asmrGet(`${ASMR_API_BASE}/workInfo/${encodeURIComponent(workId)}`)
    let data = res.data
    if (typeof data === 'string') { try { data = JSON.parse(data) } catch (_) {} }
    return data
  },
  asmrOneGetTracks: async (workId) => {
    const res = await asmrGet(`${ASMR_API_BASE}/tracks/${encodeURIComponent(workId)}?v=2`)
    let data = res.data
    if (typeof data === 'string') {
      try {
        data = JSON.parse(data)
      } catch (_) {
        throw new Error('曲目响应不是有效 JSON')
      }
    }
    return normalizeTracks(data)
  },
  asmrOneGetTags: async () => {
    const res = await asmrGet(`${ASMR_API_BASE}/tags/`)
    let data = res.data
    if (typeof data === 'string') { try { data = JSON.parse(data) } catch (_) {} }
    return data
  },
  asmrOneDownloadFile: async ({ url, savePath, fileName }) => {
    if (!isNative()) return { success: false, error: '仅支持手机端' }
    const id = 'single_' + Date.now()
    try {
      const res = await Native.downloadFile({ id, url, dirPath: savePath, fileName })
      return { success: true, path: res.path, size: res.size }
    } catch (e) {
      return { success: false, error: e?.message || '下载失败', cancelled: String(e?.message || '').includes('取消') }
    }
  },
  asmrOneCancelDownload: async () => true,

  // ----- 下载队列 -----
  ...downloadAPI,
  onDownloadProgress: subscribe('download:progress'),
  onDownloadState: subscribe('download:state'),
  onDownloadTaskComplete: subscribe('download:taskComplete'),
  onDownloadTaskFailed: subscribe('download:taskFailed'),
  selectDownloadDir: async () => {
    if (!isNative()) return null
    if (!(await checkAccess())) {
      requireAccess()
      return null
    }
    try {
      const res = await Native.pickDirectory({ startPath: lastPickedDir || nativeInfo.downloadDir })
      if (res?.path) { lastPickedDir = res.path; return res.path }
    } catch (e) {
      if (e?.code === 'NO_ACCESS' || String(e?.message || '').includes('NO_ACCESS')) requireAccess()
    }
    return null
  },

  // ----- 翻译 -----
  translateText: async (text, targetLang = 'zh-CN', engineOverride, extraOptionsOverride) => {
    const settings = await db.getSettings().catch(() => ({}))
    const engine = engineOverride || settings.translateEngine || 'google'
    const extra = await buildTranslateOptions(engine, extraOptionsOverride)
    return await trText(text, targetLang || 'zh-CN', engine, extra)
  },
  translateBatch: async (texts, targetLang = 'zh-CN', cancelId) => {
    const settings = await db.getSettings().catch(() => ({}))
    const engine = settings.translateEngine || 'google'
    const extra = await buildTranslateOptions(engine, null)
    extra.cancelId = cancelId
    return await trBatch(texts, targetLang || 'zh-CN', engine, extra)
  },
  translateCancel: (cancelId) => trCancel(cancelId),
  translateGetCache: (workId, audioPath) => db.getTranslateCache(workId, audioPath),
  translateSaveCache: (workId, audioPath, cues) => db.saveTranslateCache(workId, audioPath, cues),
  translateClearCache: () => db.clearTranslateCache(),

  // ----- 收藏 / 分组 / 书签 / 标签 -----
  favoritesGetAll: () => db.getAllFavorites(),
  favoritesIsFavorite: (workId) => db.isFavorite(workId),
  favoritesAdd: (workId, workInfo) => db.addFavorite(workId, workInfo),
  favoritesRemove: (workId) => db.removeFavorite(workId),
  favoritesToggle: (workId, workInfo) => db.toggleFavorite(workId, workInfo),
  folderGroupsGetAll: () => db.getAllFolderGroups(),
  folderGroupsCreate: (name, color) => db.createFolderGroup(name, color),
  folderGroupsRename: (id, name) => db.renameFolderGroup(id, name),
  folderGroupsSetColor: (id, color) => db.setFolderGroupColor(id, color),
  folderGroupsDelete: (id, moveToGroupId) => db.deleteFolderGroup(id, moveToGroupId),
  folderGroupsReorder: (groupIds) => db.reorderFolderGroups(groupIds),
  folderGroupsSetWorkGroup: (workId, groupId) => db.setWorkFolderGroup(workId, groupId),
  folderGroupsGetWorks: (groupId) => db.getWorksByFolderGroup(groupId),
  bookmarksGetAll: () => db.getAllBookmarks(),
  bookmarksGetByWork: (workId) => db.getBookmarksByWork(workId),
  bookmarksGetByAudio: (workId, audioPath) => db.getBookmarksByAudio(workId, audioPath),
  bookmarksAdd: (bookmark) => db.addBookmark(bookmark),
  bookmarksUpdate: (id, data) => db.updateBookmark(id, data),
  bookmarksDelete: (id) => db.deleteBookmark(id),
  bookmarksDeleteByWork: (workId) => db.deleteBookmarksByWork(workId),
  bookmarksClearAll: () => db.clearAllBookmarks(),
  tagsGetAll: () => db.getAllTags(),
  tagsGetMetadata: (tagName) => db.getTagMetadata(tagName),
  tagsSetColor: (tagName, color) => db.setTagColor(tagName, color),
  tagsRename: (oldName, newName) => db.renameTag(oldName, newName),
  tagsMerge: (sourceNames, targetName) => db.mergeTags(sourceNames, targetName),
  tagsDelete: (tagName) => db.deleteTag(tagName),
  tagsAddToWork: (workId, tagName) => db.addTagToWork(workId, tagName),
  tagsRemoveFromWork: (workId, tagName) => db.removeTagFromWork(workId, tagName),
  tagsBatchAdd: (workIds, tagNames) => db.batchAddTags(workIds, tagNames),
  tagsBatchRemove: (workIds, tagNames) => db.batchRemoveTags(workIds, tagNames),

  // ----- 队列 / 上次播放状态 -----
  playQueueGet: () => db.getPlayQueue(),
  playQueueSave: (queue) => db.savePlayQueue(queue),
  playQueueClear: () => db.clearPlayQueue(),
  lastPlayStateGet: () => db.getLastPlayState(),
  lastPlayStateSave: (state) => db.saveLastPlayState(state),

  // ----- 备份 / 文本文件 -----
  backupGetStats: () => db.getDataStats(),
  backupExport: (keys) => db.exportData(keys),
  backupImport: (jsonString, mode) => db.importData(jsonString, mode),
  backupSaveFile: async (jsonString, defaultName) => {
    if (!isNative()) return null
    try {
      const name = defaultName || `lingyin-backup-${new Date().toISOString().slice(0, 10)}.json`
      const res = await Native.saveText({ fileName: name, content: jsonString, subDir: 'Backup' })
      return res?.path || null
    } catch (e) {
      console.error('[Bridge] 保存备份失败:', e?.message)
      return null
    }
  },
  backupOpenFile: async () => {
    const files = await pickFilesInternal(false)
    if (!files.length) return null
    const f = files[0]
    try {
      const res = await Native.readText({ path: f.path, encoding: 'utf-8' })
      return { filePath: f.path, content: res?.content ?? '' }
    } catch (_) { return null }
  },
  saveTextFile: async (content, defaultName, filterName, extensions) => {
    if (!isNative()) return null
    try {
      const res = await Native.saveText({ fileName: defaultName || `lingyin_${Date.now()}.txt`, content: content ?? '' })
      return res?.path || null
    } catch (e) {
      console.error('[Bridge] 保存文件失败:', e?.message)
      return null
    }
  },
  openTextFile: async (filterName, extensions) => {
    const files = await pickFilesInternal(false)
    if (!files.length) return null
    const f = files[0]
    try {
      const res = await Native.readText({ path: f.path, encoding: 'utf-8' })
      return { filePath: f.path, content: res?.content ?? '' }
    } catch (_) { return null }
  },

  // ----- 窗口 / 托盘 / 迷你播放器 / 快捷键 / 通知（手机端为空实现） -----
  windowMinimize: () => {}, windowMaximize: () => {}, windowClose: () => {},
  windowIsMaximized: () => false, windowHide: () => {}, windowShow: () => {}, windowIsVisible: () => true,
  trayUpdatePlayState: () => {},
  onTrayTogglePlay: () => () => {}, onTrayPrevTrack: () => () => {}, onTrayNextTrack: () => () => {},
  globalShortcutRegister: () => false, globalShortcutUnregister: () => false, globalShortcutIsRegistered: () => false,
  onGlobalShortcutPlayPause: () => () => {}, onGlobalShortcutNextTrack: () => () => {},
  onGlobalShortcutPrevTrack: () => () => {}, onGlobalShortcutStop: () => () => {},
  notificationShow: () => {},
  miniPlayerOpen: () => {}, miniPlayerClose: () => {}, miniPlayerIsOpen: () => false,
  miniPlayerUpdateState: () => {}, miniPlayerGetState: () => null, miniPlayerTogglePlay: () => {},
  miniPlayerPrevTrack: () => {}, miniPlayerNextTrack: () => {}, miniPlayerShowMain: () => {}, miniPlayerStartDrag: () => {},
  onMiniPlayerStateUpdate: () => () => {}, onMiniPlayerTogglePlay: () => () => {},
  onMiniPlayerPrevTrack: () => () => {}, onMiniPlayerNextTrack: () => () => {},

  // ----- Android 原生前台媒体服务与音频焦点 -----
  nativeMediaUpdate: async (state) => {
    if (!isNative()) return false
    try {
      await Native.updateMediaPlayback(state || {})
      return true
    } catch (_) {
      return false
    }
  },
  onNativeMediaAction: subscribe('native:mediaAction'),

  // ----- 版本与更新 -----
  prewarmCdn: (urls) => {
    if (!isNative()) return Promise.resolve(false)
    const list = (Array.isArray(urls) ? urls : [urls]).filter((u) => typeof u === 'string' && /^https?:\/\//i.test(u))
    if (!list.length) return Promise.resolve(false)
    return Native.prewarmCdn({ urls: list.slice(0, 4) }).then(() => true).catch(() => false)
  },
  getAppVersion: async () => nativeInfo.versionName || '1.56.0',
  updaterCheck: async () => ({ hasUpdate: false, currentVersion: nativeInfo.versionName || '1.56.0', isMobile: true }),
  updaterDownload: async () => ({ success: false }),
  updaterCancelDownload: () => false,
  updaterShowInFolder: () => {},
  updaterOpenRelease: () => {},
  onUpdateProgress: () => () => {},
  onUpdateAvailable: () => () => {},

  // ----- 媒体同步 -----
  mediaSyncLibrary: () => mediaSyncLibrary(),
  mediaSyncStartAutoScrape: (opts) => mediaSyncStartAutoScrape(opts),
  mediaSyncStopAutoScrape: async () => { scrapeStopped = true; scrapeRunning = false; return true },
  onMediaSyncScrapeProgress: subscribe('mediaSync:scrapeProgress'),
}

// ==================== 初始化 ====================

export async function installMobileBridge() {
  if (isNative()) {
    // 全局劫持关闭后，axios 统一走原生适配器（API/DLsite/翻译仍可带 Referer/UA 并遵循系统代理），
    // 而 window.fetch 恢复为 WebView 原生实现，访问 127.0.0.1 本地媒体服务器不会被塞进代理。
    installNativeAxiosAdapter()
    try {
      const info = await Native.getInfo()
      nativeInfo = { ...nativeInfo, ...info }
    } catch (e) {
      console.error('[Bridge] 获取原生信息失败:', e)
    }
    // 本地服务器可能稍晚绑定，短暂轮询一次
    if (!nativeInfo.port) {
      for (let i = 0; i < 10 && !nativeInfo.port; i++) {
        await new Promise((r) => setTimeout(r, 150))
        try {
          const info = await Native.getInfo()
          nativeInfo = { ...nativeInfo, ...info }
        } catch (_) {}
      }
    }
    try {
      await Native.addListener('downloadProgress', onNativeProgress)
    } catch (e) {
      console.warn('[Bridge] 注册下载进度监听失败:', e)
    }
    try {
      await Native.addListener('mediaAction', (payload) => emit('native:mediaAction', payload))
    } catch (e) {
      console.warn('[Bridge] 注册原生媒体控制事件失败:', e)
    }
  }

  window.__lingyinMediaUrl = toMediaUrl
  window.electronAPI = mobileAPI
  window.__lingyinNativeInfo = nativeInfo

  await db.initDB()
  try {
    if (isNative()) {
      CapApp.addListener('pause', () => { db.flushDB() })
      CapApp.addListener('appStateChange', (state) => { if (!state.isActive) db.flushDB() })
      document.addEventListener('visibilitychange', () => { if (document.hidden) db.flushDB() })
    }
  } catch (_) {}
  return mobileAPI
}

export { db, Native }
