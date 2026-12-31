import { useEffect, useRef } from 'react'
import { DEFAULT_SHORTCUTS, matchShortcut, parseShortcut } from '../utils/shortcuts'
import { stepPlaybackRate } from '../utils/playback'

export function useKeyboardShortcuts(params) {
  const paramsRef = useRef(params)
  paramsRef.current = params

  useEffect(() => {
    const handleKeyDown = (e) => {
      const {
        settings,
        playerRef,
        isImmersive,
        setIsImmersive,
        showGlobalSearch,
        setShowGlobalSearch,
        showSettingsModal,
        setShowSettingsModal,
        showDownloadModal,
        setShowDownloadModal,
        showQueuePanel,
        setShowQueuePanel,
        currentAudio,
        handlePrevAudio,
        handleNextAudio,
        onPlaybackRateChange,
        onToggleScript,
        onHotSwapVariant,
      } = paramsRef.current

      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.isContentEditable) {
        if (e.key === 'Escape') {
          // GlobalSearchModal 在打开时自行接管 Escape（优先清空关键词，再关闭）
          if (showGlobalSearch) return
          if (showSettingsModal) {
            e.preventDefault()
            setShowSettingsModal?.(false)
          } else if (showDownloadModal) {
            e.preventDefault()
            setShowDownloadModal?.(false)
          } else if (showQueuePanel) {
            e.preventDefault()
            setShowQueuePanel?.(false)
          }
        }
        return
      }

      const shortcuts = settings?.shortcuts || DEFAULT_SHORTCUTS

      if (matchShortcut(e, shortcuts.exitImmersive)) {
        if (showGlobalSearch) return
        if (showSettingsModal) {
          e.preventDefault()
          setShowSettingsModal?.(false)
          return
        }
        if (showDownloadModal) {
          e.preventDefault()
          setShowDownloadModal?.(false)
          return
        }
        if (showQueuePanel) {
          e.preventDefault()
          setShowQueuePanel?.(false)
          return
        }
        if (isImmersive) {
          e.preventDefault()
          setIsImmersive?.(false)
        }
        return
      }

      if (matchShortcut(e, shortcuts.playPause)) {
        e.preventDefault()
        playerRef?.current?.playPause?.()
        return
      }

      if (matchShortcut(e, shortcuts.prevTrack)) {
        e.preventDefault()
        handlePrevAudio?.()
        return
      }

      if (matchShortcut(e, shortcuts.nextTrack)) {
        e.preventDefault()
        handleNextAudio?.()
        return
      }

      if (matchShortcut(e, shortcuts.volumeUp)) {
        e.preventDefault()
        if (playerRef?.current) {
          const currentVol = playerRef.current.getVolume?.() ?? ((settings?.defaultVolume || 80) / 100)
          playerRef.current.setVolume?.(Math.min(1, currentVol + 0.05))
        }
        return
      }

      if (matchShortcut(e, shortcuts.volumeDown)) {
        e.preventDefault()
        if (playerRef?.current) {
          const currentVol = playerRef.current.getVolume?.() ?? ((settings?.defaultVolume || 80) / 100)
          playerRef.current.setVolume?.(Math.max(0, currentVol - 0.05))
        }
        return
      }

      if (matchShortcut(e, shortcuts.toggleMute)) {
        e.preventDefault()
        playerRef?.current?.toggleMute?.()
        return
      }

      if (matchShortcut(e, shortcuts.seekBackward)) {
        e.preventDefault()
        playerRef?.current?.skipBackward?.(settings?.skipSeconds || 5)
        return
      }

      if (matchShortcut(e, shortcuts.seekForward)) {
        e.preventDefault()
        playerRef?.current?.skipForward?.(settings?.skipSeconds || 5)
        return
      }

      if (matchShortcut(e, shortcuts.toggleAbLoop)) {
        e.preventDefault()
        if (currentAudio) {
          playerRef?.current?.cycleAbLoop?.()
        }
        return
      }

      if (matchShortcut(e, shortcuts.speedUp)) {
        e.preventDefault()
        onPlaybackRateChange?.(stepPlaybackRate(settings?.playbackRate ?? 1, 'up'))
        return
      }

      if (matchShortcut(e, shortcuts.speedDown)) {
        e.preventDefault()
        onPlaybackRateChange?.(stepPlaybackRate(settings?.playbackRate ?? 1, 'down'))
        return
      }

      if (matchShortcut(e, shortcuts.toggleImmersive)) {
        e.preventDefault()
        if (currentAudio) {
          setIsImmersive?.((prev) => !prev)
        }
        return
      }

      if (matchShortcut(e, shortcuts.toggleQueue)) {
        e.preventDefault()
        setShowQueuePanel?.((prev) => !prev)
        return
      }

      if (matchShortcut(e, shortcuts.openSettings)) {
        e.preventDefault()
        setShowSettingsModal?.(true)
        return
      }

      if (matchShortcut(e, shortcuts.toggleScript)) {
        e.preventDefault()
        onToggleScript?.()
        return
      }

      if (matchShortcut(e, shortcuts.hotSwapVariant)) {
        e.preventDefault()
        onHotSwapVariant?.()
        return
      }

      if (matchShortcut(e, shortcuts.globalSearch)) {
        e.preventDefault()
        setShowGlobalSearch?.((prev) => !prev)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  return {
    parseShortcut,
    matchShortcut,
  }
}
