// Android 返回键 / 返回手势的统一调度栈。
// App 只向 Capacitor 注册一个 backButton 监听，收到系统返回时依次询问已注册的处理器：
// 高优先级（弹窗、沉浸页）先于页面级处理器；同优先级下后注册的（更靠上层）先执行。
// 处理器返回 true 表示已消费本次返回；全部未消费时由 App 执行默认行为（退到后台）。
const handlers = []
let seq = 0

export function registerBackHandler(fn, { priority = 0 } = {}) {
  if (typeof fn !== 'function') return () => {}
  const entry = { fn, priority, order: ++seq, active: true }
  handlers.push(entry)
  return () => {
    entry.active = false
    const index = handlers.indexOf(entry)
    if (index >= 0) handlers.splice(index, 1)
  }
}

export function runBackHandlers() {
  const ordered = handlers
    .filter((h) => h.active)
    .sort((a, b) => (b.priority - a.priority) || (b.order - a.order))
  for (const entry of ordered) {
    try {
      if (entry.fn() === true) return true
    } catch (e) {
      console.warn('[back] 返回处理器异常:', e?.message || e)
    }
  }
  return false
}

export function backHandlerCount() {
  return handlers.filter((h) => h.active).length
}

// 诊断用：导出当前已注册处理器的优先级/顺序快照（不含函数本身）
export function backHandlerSnapshots() {
  return handlers
    .filter((h) => h.active)
    .map((h) => ({ priority: h.priority, order: h.order }))
    .sort((a, b) => (b.priority - a.priority) || (b.order - a.order))
}
