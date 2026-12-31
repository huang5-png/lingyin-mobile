// 原生 axios 适配器：CapacitorHttp.enabled=false 时 window.fetch / XMLHttpRequest 不再被全局劫持
// （否则 Android 设置全局 HTTP 代理/VPN 时，连 http://127.0.0.1 的本地媒体服务器都会被塞进代理）。
// 桥接层的所有 axios 请求（ASMR-One / DLsite / 翻译）通过本适配器走原生 OkHttp：
// 原生请求可设置 User-Agent / Referer / Origin 且不受 WebView CORS 限制，并自动遵循系统代理/VPN。
import axios from 'axios'
import { CapacitorHttp } from '@capacitor/core'

function buildUrl(config) {
  let url = config.url || ''
  if (config.baseURL && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    url = String(config.baseURL).replace(/\/+$/, '') + '/' + url.replace(/^\/+/, '')
  }
  const params = config.params
  if (params && typeof params === 'object') {
    const us = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null) continue
      if (Array.isArray(v)) v.forEach((x) => us.append(k, String(x)))
      else us.append(k, String(v))
    }
    const q = us.toString()
    if (q) url += (url.includes('?') ? '&' : '?') + q
  }
  return url
}

function makeCancelError(config) {
  const err = new Error('canceled')
  err.name = 'CancelError'
  err.code = 'ERR_CANCELED'
  err.config = config
  return err
}

function makeNetworkError(e, config) {
  if (e && e.code === 'ERR_CANCELED') return e
  const raw = e && (e.message || e.errorMessage || e)
  const err = new Error(String(raw && raw.message ? raw.message : raw || 'Network Error'))
  err.name = 'AxiosError'
  err.code = 'ERR_NETWORK'
  err.isAxiosError = true
  err.config = config
  if (e && e.errorMessage) err.message = String(e.errorMessage)
  return err
}

async function nativeAdapter(config) {
  if (config.signal && config.signal.aborted) throw makeCancelError(config)
  const url = buildUrl(config)
  const method = String(config.method || 'get').toUpperCase()
  let headers = {}
  if (config.headers) {
    headers = typeof config.headers.toJSON === 'function' ? config.headers.toJSON() : { ...config.headers }
  }
  for (const k of Object.keys(headers)) {
    if (headers[k] === undefined || headers[k] === null) delete headers[k]
  }
  let data = config.data
  if (data !== undefined && data !== null && typeof data !== 'string') {
    // 正常情况下 axios 已在 transformRequest 中序列化；这里兜底处理直接调用 adapter 的场景
    if (typeof URLSearchParams !== 'undefined' && data instanceof URLSearchParams) data = data.toString()
    else if (typeof data === 'object' && !(data instanceof ArrayBuffer)) {
      data = JSON.stringify(data)
      if (!Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = 'application/json'
    }
  }
  const timeout = Number(config.timeout) > 0 ? Number(config.timeout) : 20000
  const responseType = config.responseType === 'arraybuffer' || config.responseType === 'blob' || config.responseType === 'text'
    ? config.responseType
    : undefined
  const options = {
    url,
    method,
    headers,
    connectTimeout: timeout,
    readTimeout: timeout,
  }
  if (data !== undefined && data !== null) options.data = data
  if (responseType) options.responseType = responseType

  let res
  try {
    res = await CapacitorHttp.request(options)
  } catch (e) {
    throw makeNetworkError(e, config)
  }
  if (config.signal && config.signal.aborted) throw makeCancelError(config)

  const validateStatus = config.validateStatus || ((s) => s >= 200 && s < 300)
  if (!validateStatus(res.status)) {
    const err = new Error('Request failed with status code ' + res.status)
    err.name = 'AxiosError'
    err.code = res.status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST'
    err.isAxiosError = true
    err.config = config
    err.response = { data: res.data, status: res.status, statusText: '', headers: res.headers || {}, config }
    throw err
  }
  return {
    data: res.data,
    status: res.status,
    statusText: '',
    headers: res.headers || {},
    config,
    request: res,
  }
}

let installed = false
export function installNativeAxiosAdapter() {
  if (installed) return
  installed = true
  axios.defaults.adapter = nativeAdapter
}