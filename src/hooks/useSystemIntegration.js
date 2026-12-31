import { useEffect, useCallback, useRef } from 'react'
import { Capacitor } from '@capacitor/core'

export function useSystemIntegration({
  playerRef,
  settings,
  currentAudio,
  playingWork,
  selectedWork,
  handlePrevAudio,
  handleNextAudio,
}) {
  const activeWork = playingWork || selectedWork
  const isNativeMobile = typeof Capacitor?.isNativePlatform === 'function' && Capacitor.isNativePlatform()

  // ===== 系统托盘集成（仅桌面端有效，移动端跳过空转轮询）=====
  const isPlayingRef = useRef(false)
  const lastTrayTitleRef = useRef('')

  useEffect(() => {
    if (isNativeMobile) return
    if (!window.electronAPI?.onTrayTogglePlay) return

    const cleanupToggle = window.electronAPI.onTrayTogglePlay(() => {
      playerRef.current?.playPause?.()
    })

    const cleanupPrev = window.electronAPI.onTrayPrevTrack(() => {
      handlePrevAudio()
    })

    const cleanupNext = window.electronAPI.onTrayNextTrack(() => {
      handleNextAudio()
    })

    return () => {
      cleanupToggle?.()
      cleanupPrev?.()
      cleanupNext?.()
    }
  }, [isNativeMobile, handlePrevAudio, handleNextAudio])

  useEffect(() => {
    if (isNativeMobile) return
    if (!window.electronAPI?.trayUpdatePlayState) return

    const updateTrayState = () => {
      const isPlaying = playerRef.current?.isPlaying?.() || false
      const title = currentAudio?.name || ''
      if (isPlaying !== isPlayingRef.current || title !== lastTrayTitleRef.current) {
        isPlayingRef.current = isPlaying
        lastTrayTitleRef.current = title
        window.electronAPI.trayUpdatePlayState(isPlaying, title)
      }
    }

    const timer = setInterval(updateTrayState, 1000)
    updateTrayState()

    return () => clearInterval(timer)
  }, [isNativeMobile, currentAudio])

  // ===== 迷你播放器集成（仅桌面端有效，移动端跳过 500ms 空转轮询）=====
  const miniPlayerStateRef = useRef({
    isPlaying: false,
    title: '',
    cover: '',
    currentTime: 0,
    duration: 0,
    workTitle: '',
  })

  useEffect(() => {
    if (isNativeMobile) return
    if (!window.electronAPI?.onMiniPlayerTogglePlay) return

    const cleanupToggle = window.electronAPI.onMiniPlayerTogglePlay(() => {
      playerRef.current?.playPause?.()
    })

    const cleanupPrev = window.electronAPI.onMiniPlayerPrevTrack(() => {
      handlePrevAudio()
    })

    const cleanupNext = window.electronAPI.onMiniPlayerNextTrack(() => {
      handleNextAudio()
    })

    return () => {
      cleanupToggle?.()
      cleanupPrev?.()
      cleanupNext?.()
    }
  }, [isNativeMobile, handlePrevAudio, handleNextAudio])

  useEffect(() => {
    if (isNativeMobile) return
    if (!window.electronAPI?.miniPlayerUpdateState) return

    const updateMiniPlayerState = () => {
      const isPlaying = playerRef.current?.isPlaying?.() || false
      const title = currentAudio?.name || ''
      const cover = activeWork?.cover || ''
      const currentTime = playerRef.current?.getCurrentTime?.() || 0
      const duration = playerRef.current?.getDuration?.() || 0
      const workTitle = activeWork?.title || ''

      const prev = miniPlayerStateRef.current
      if (
        isPlaying !== prev.isPlaying ||
        title !== prev.title ||
        cover !== prev.cover ||
        Math.abs(currentTime - prev.currentTime) > 0.5 ||
        duration !== prev.duration ||
        workTitle !== prev.workTitle
      ) {
        miniPlayerStateRef.current = {
          isPlaying,
          title,
          cover,
          currentTime,
          duration,
          workTitle,
        }
        window.electronAPI.miniPlayerUpdateState(miniPlayerStateRef.current)
      }
    }

    const timer = setInterval(updateMiniPlayerState, 500)
    updateMiniPlayerState()

    return () => clearInterval(timer)
  }, [isNativeMobile, currentAudio, activeWork])

  // ===== Android 原生前台媒体服务 + 音频焦点联动 =====
  const nativeMediaStateRef = useRef({
    title: '',
    artist: '',
    album: '',
    isPlaying: false,
    hasAudio: false,
  })

  useEffect(() => {
    if (!isNativeMobile || !window.electronAPI?.onNativeMediaAction) return
    const unsub = window.electronAPI.onNativeMediaAction((payload) => {
      const action = payload?.action
      if (action === 'play') playerRef.current?.play?.()
      else if (action === 'pause') playerRef.current?.pause?.()
      else if (action === 'toggle') playerRef.current?.playPause?.()
      else if (action === 'prev') handlePrevAudio?.()
      else if (action === 'next') handleNextAudio?.()
      else if (action === 'stop') playerRef.current?.pause?.()
    })
    return () => unsub?.()
  }, [isNativeMobile, handlePrevAudio, handleNextAudio])

  // ===== 系统媒体集成（MediaSession + 原生前台服务同步）=====
  const mediaSessionStateRef = useRef({
    title: '',
    artist: '',
    album: '',
    artwork: '',
    isPlaying: false,
    currentTime: 0,
    duration: 0,
  })

  const updateMediaSession = useCallback(() => {
    const title = currentAudio?.name || ''
    const artist = activeWork?.circle || ''
    const album = activeWork?.title || activeWork?.folderName || ''
    const artwork = activeWork?.cover || ''
    const isPlaying = playerRef.current?.isPlaying?.() || false
    const currentTime = playerRef.current?.getCurrentTime?.() || 0
    const duration = playerRef.current?.getDuration?.() || 0

    // 同步到 Android 原生 ForegroundService（仅在核心播放状态/曲目变更时跨桥一次）
    if (isNativeMobile && window.electronAPI?.nativeMediaUpdate) {
      const prevNative = nativeMediaStateRef.current
      const hasAudio = !!currentAudio
      if (
        prevNative.hasAudio !== hasAudio ||
        prevNative.isPlaying !== isPlaying ||
        prevNative.title !== title ||
        prevNative.artist !== artist ||
        prevNative.album !== album
      ) {
        nativeMediaStateRef.current = { title, artist, album, isPlaying, hasAudio }
        window.electronAPI.nativeMediaUpdate({
          active: hasAudio,
          isPlaying,
          title: title || '聆音',
          artist: artist || album || '聆音',
          album,
        }).catch?.(() => {})
      }
    }

    if (!settings.enableMediaSession) return
    if (typeof navigator === 'undefined' || !navigator.mediaSession) return

    const prev = mediaSessionStateRef.current
    const metaChanged =
      title !== prev.title ||
      artist !== prev.artist ||
      album !== prev.album ||
      artwork !== prev.artwork
    const stateChanged = isPlaying !== prev.isPlaying
    const posChanged = Math.abs(currentTime - prev.currentTime) >= 1 || duration !== prev.duration

    if (!metaChanged && !stateChanged && !posChanged) return

    mediaSessionStateRef.current = {
      title,
      artist,
      album,
      artwork,
      isPlaying,
      currentTime,
      duration,
    }

    try {
      if ('mediaSession' in navigator) {
        // 仅在曲目/封面元数据实际变化时才重建 MediaMetadata，避免每秒重复推送封面
        if (metaChanged) {
          navigator.mediaSession.metadata = new MediaMetadata({
            title: title || '聆音',
            artist: artist || '未知社团',
            album: album || '',
            artwork: artwork ? [{ src: artwork, sizes: '512x512', type: 'image/jpeg' }] : [],
          })
        }

        if (stateChanged || metaChanged) {
          navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused'
        }

        if (duration > 0 && Number.isFinite(duration)) {
          const safePos = Math.max(0, Math.min(currentTime, duration))
          navigator.mediaSession.setPositionState({
            duration,
            playbackRate: playerRef.current?.getPlaybackRate?.() || 1,
            position: safePos,
          })
        }
      }
    } catch (e) {
      // 静默失败
    }
  }, [currentAudio, activeWork, settings.enableMediaSession, isNativeMobile])

  useEffect(() => {
    if (!settings.enableMediaSession) return
    if (typeof navigator === 'undefined' || !navigator.mediaSession) return

    const handlePlay = () => {
      playerRef.current?.play?.()
    }

    const handlePause = () => {
      playerRef.current?.pause?.()
    }

    const handleNextTrack = () => {
      handleNextAudio()
    }

    const handlePrevTrack = () => {
      handlePrevAudio()
    }

    const handleSeekBackward = (details) => {
      if (playerRef.current) {
        const skipSeconds = details.seekOffset || 5
        playerRef.current.skipBackward?.(skipSeconds)
      }
    }

    const handleSeekForward = (details) => {
      if (playerRef.current) {
        const skipSeconds = details.seekOffset || 5
        playerRef.current.skipForward?.(skipSeconds)
      }
    }

    const handleSeekTo = (details) => {
      if (playerRef.current && details.seekTime !== undefined) {
        playerRef.current.seekTo?.(details.seekTime)
      }
    }

    try {
      navigator.mediaSession.setActionHandler('play', handlePlay)
      navigator.mediaSession.setActionHandler('pause', handlePause)
      navigator.mediaSession.setActionHandler('nexttrack', handleNextTrack)
      navigator.mediaSession.setActionHandler('previoustrack', handlePrevTrack)
      navigator.mediaSession.setActionHandler('seekbackward', handleSeekBackward)
      navigator.mediaSession.setActionHandler('seekforward', handleSeekForward)
      navigator.mediaSession.setActionHandler('seekto', handleSeekTo)
    } catch (e) {
      // 部分浏览器/系统不支持所有 action
    }

    return () => {
      try {
        navigator.mediaSession.setActionHandler('play', null)
        navigator.mediaSession.setActionHandler('pause', null)
        navigator.mediaSession.setActionHandler('nexttrack', null)
        navigator.mediaSession.setActionHandler('previoustrack', null)
        navigator.mediaSession.setActionHandler('seekbackward', null)
        navigator.mediaSession.setActionHandler('seekforward', null)
        navigator.mediaSession.setActionHandler('seekto', null)
      } catch (e) {}
    }
  }, [settings.enableMediaSession, handleNextAudio, handlePrevAudio])

  useEffect(() => {
    if (!settings.enableMediaSession && !isNativeMobile) return

    const timer = setInterval(updateMediaSession, 1000)
    updateMediaSession()

    return () => clearInterval(timer)
  }, [updateMediaSession, settings.enableMediaSession, isNativeMobile])

  // ===== 全局媒体快捷键监听（仅桌面端）=====
  useEffect(() => {
    if (isNativeMobile) return
    if (!window.electronAPI?.onGlobalShortcutPlayPause) return

    const cleanupToggle = window.electronAPI.onGlobalShortcutPlayPause(() => {
      playerRef.current?.playPause?.()
    })

    const cleanupPrev = window.electronAPI.onGlobalShortcutPrevTrack(() => {
      handlePrevAudio()
    })

    const cleanupNext = window.electronAPI.onGlobalShortcutNextTrack(() => {
      handleNextAudio()
    })

    const cleanupStop = window.electronAPI.onGlobalShortcutStop(() => {
      playerRef.current?.pause?.()
    })

    return () => {
      cleanupToggle?.()
      cleanupPrev?.()
      cleanupNext?.()
      cleanupStop?.()
    }
  }, [isNativeMobile, handlePrevAudio, handleNextAudio])

  // ===== 曲目切换系统通知（仅桌面端）=====
  const lastNotifiedAudioRef = useRef('')

  useEffect(() => {
    if (isNativeMobile) return
    if (!settings.trackChangeNotification) return
    if (!window.electronAPI?.notificationShow) return
    if (!currentAudio) return

    const audioKey = currentAudio.path || currentAudio.name
    if (lastNotifiedAudioRef.current === audioKey) return

    const isPlaying = playerRef.current?.isPlaying?.()
    if (!isPlaying) return

    lastNotifiedAudioRef.current = audioKey

    try {
      window.electronAPI.notificationShow({
        title: currentAudio.name || '正在播放',
        body: activeWork?.title || activeWork?.folderName || '',
        icon: activeWork?.cover || '',
      })
    } catch (e) {
      // 静默失败
    }
  }, [isNativeMobile, currentAudio, activeWork, settings.trackChangeNotification])
}