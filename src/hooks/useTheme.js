import { useEffect, useRef, useState } from 'react'
import { applyThemeColors, getAccentColorForTheme } from '../utils/themePresets'

export function useTheme({ settings }) {
  const [systemTheme, setSystemTheme] = useState(() => {
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
    }
    return 'light'
  })

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const handler = (e) => {
      setSystemTheme(e.matches ? 'dark' : 'light')
    }
    setSystemTheme(mq.matches ? 'dark' : 'light')
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [])

  const isDarkMode = settings.theme === 'auto'
    ? systemTheme === 'dark'
    : settings.theme === 'dark'

  const prevResolvedThemeRef = useRef(null)

  const currentAccentColor = getAccentColorForTheme(
    settings.accentPreset || 'warm-orange',
    settings.customAccentColor,
    isDarkMode,
  )

  useEffect(() => {
    const BASE_WIDTH = 1400
    const BASE_HEIGHT = 900
    const MIN_ZOOM = 0.6
    const MAX_ZOOM = 1.2

    const isTouchOrCompact = () => {
      const coarse = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches
      const native = typeof window.Capacitor?.isNativePlatform === 'function' && window.Capacitor.isNativePlatform()
      return native || coarse || window.innerWidth < 1280
    }

    const updateZoom = () => {
      // 手机/平板使用真实响应式布局，不做整页缩放；电脑宽屏保留原窗口自适应缩放
      if (isTouchOrCompact()) {
        if (document.body.style.zoom) document.body.style.zoom = ''
        return
      }
      const winWidth = window.innerWidth
      const winHeight = window.innerHeight
      const zoomX = winWidth / BASE_WIDTH
      const zoomY = winHeight / BASE_HEIGHT
      const zoom = Math.min(zoomX, zoomY)
      const clampedZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom))
      document.body.style.zoom = clampedZoom
    }

    updateZoom()
    window.addEventListener('resize', updateZoom)
    return () => window.removeEventListener('resize', updateZoom)
  }, [])

  useEffect(() => {
    const root = document.documentElement
    root.style.setProperty('--sidebar-width', `${settings.sidebarWidth}px`)
    root.style.setProperty('--lyric-width', `${settings.lyricWidth}px`)
    root.style.setProperty('--player-height', `${settings.playerHeight}px`)
  }, [settings.sidebarWidth, settings.lyricWidth, settings.playerHeight])

  useEffect(() => {
    const root = document.documentElement
    const appRoot = document.getElementById('root')
    const targetTheme = isDarkMode ? 'dark' : 'light'
    const prevTheme = prevResolvedThemeRef.current
    prevResolvedThemeRef.current = targetTheme

    if (prevTheme && prevTheme !== targetTheme && appRoot) {
      appRoot.classList.add('theme-transitioning')
      root.setAttribute('data-theme', targetTheme)
      applyThemeColors(currentAccentColor, isDarkMode)
      const timer = setTimeout(() => {
        appRoot.classList.remove('theme-transitioning')
      }, 550)
      return () => {
        clearTimeout(timer)
        appRoot.classList.remove('theme-transitioning')
      }
    }

    root.setAttribute('data-theme', targetTheme)
    applyThemeColors(currentAccentColor, isDarkMode)
  }, [isDarkMode, currentAccentColor])

  return {
    isDarkMode,
    systemTheme,
    currentAccentColor,
  }
}
