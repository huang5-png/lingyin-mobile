import { useEffect, useRef } from 'react'
import { registerBackHandler } from '../utils/backStack'

// 在组件内注册 Android 返回键处理器。handler 返回 true 表示已处理（阻止继续向下一层/退出应用）。
// 用 ref 保存最新的 handler，避免每次渲染都重新注册；仅在 enabled 变化时挂载/卸载。
export function useBackHandler(handler, { enabled = true, priority = 0 } = {}) {
  const handlerRef = useRef(handler)
  handlerRef.current = handler

  useEffect(() => {
    if (!enabled) return undefined
    return registerBackHandler(() => handlerRef.current?.(), { priority })
  }, [enabled, priority])
}

export default useBackHandler