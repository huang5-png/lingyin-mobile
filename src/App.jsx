import { useState, useMemo, useCallback, useRef, useEffect, lazy, Suspense } from 'react'
import ErrorBoundary from './components/ErrorBoundary'
import LeftNavBar from './components/LeftNavBar'
import LibraryLayout from './components/LibraryLayout'
import DiscoverLayout from './components/DiscoverLayout'
import AudioPlayer from './components/AudioPlayer'
import Toast from './components/Toast'
import { Capacitor } from '@capacitor/core'
import { App as CapacitorApp } from '@capacitor/app'
import { useAppState } from './hooks/useAppState'
import { useTags } from './hooks/useTags'
import { useBackHandler } from './hooks/useBackHandler'
import { usePlaybackSelector } from './hooks/usePlaybackTime'
import { runBackHandlers, backHandlerSnapshots } from './utils/backStack'
import './App.css'

// 路由/弹窗级按需加载：首屏只保留导航、我的库/发现、播放器与 Toast，其余界面拆成异步分包。
// 分包在首屏空闲后自动预加载（见下方 useEffect），首次打开设置/沉浸页等时仍与原来一样立即显示。
const importImmersiveView = () => import('./components/ImmersiveView')
const importUsageReport = () => import('./components/UsageReport')
const importDownloadView = () => import('./components/DownloadView')
const importDownloadModal = () => import('./components/DownloadModal')
const importPlaylistView = () => import('./components/PlaylistView')
const importRecentPlaysView = () => import('./components/RecentPlaysView')
const importMoreView = () => import('./components/MoreView')
const importGlobalSearchModal = () => import('./components/GlobalSearchModal')
const importAddToPlaylistModal = () => import('./components/AddToPlaylistModal')
const importSettingsModal = () => import('./components/SettingsModal')
const importTagManagerModal = () => import('./components/TagManagerModal')
const importUpdateModal = () => import('./components/UpdateModal')
const importLightboxModal = () => import('./components/LightboxModal')
const importSeiyuuProfileModal = () => import('./components/SeiyuuProfileModal')
const importVariantComparisonModal = () => import('./components/VariantComparisonModal')

const ImmersiveView = lazy(importImmersiveView)
const UsageReport = lazy(importUsageReport)
const DownloadView = lazy(importDownloadView)
const DownloadModal = lazy(importDownloadModal)
const PlaylistView = lazy(importPlaylistView)
const RecentPlaysView = lazy(importRecentPlaysView)
const MoreView = lazy(importMoreView)
const GlobalSearchModal = lazy(importGlobalSearchModal)
const AddToPlaylistModal = lazy(importAddToPlaylistModal)
const SettingsModal = lazy(importSettingsModal)
const TagManagerModal = lazy(importTagManagerModal)
const UpdateModal = lazy(importUpdateModal)
const LightboxModal = lazy(importLightboxModal)
const SeiyuuProfileModal = lazy(importSeiyuuProfileModal)
const VariantComparisonModal = lazy(importVariantComparisonModal)

// 空闲预加载顺序：先首屏之后最可能点开的重界面，再是各类弹窗
const LAZY_PRELOADERS = [
  importSettingsModal, importImmersiveView, importGlobalSearchModal, importMoreView,
  importPlaylistView, importRecentPlaysView, importUsageReport, importDownloadView,
  importDownloadModal, importTagManagerModal, importVariantComparisonModal,
  importLightboxModal, importSeiyuuProfileModal, importAddToPlaylistModal, importUpdateModal,
]

export default function App() {
  const {
    // Refs
    playerRef,
    discoverViewRef,
    contentAreaRef,

    // Toast
    toasts,
    showToast,
    removeToast,

    // 设置
    settings,
    viewMode,
    handleSaveSettings,
    handleViewModeChange,
    handlePlaybackRateChange,

    // 视图导航
    selectedWork,
    setSelectedWork,
    currentView,
    setCurrentView,
    rightTab,
    setRightTab,
    showSettingsModal,
    setShowSettingsModal,
    showDownloadModal,
    setShowDownloadModal,
    showGlobalSearch,
    setShowGlobalSearch,
    settingsDefaultTab,
    handleOpenSettings,
    handleSelectWork,
    handleRecentPlayAutoPlay,
    handleContinueListen,
    lastPlayedAudio,
    loadLastPlayedAudio,

    // 右侧面板拖拽
    rightPanelWidth,
    handleSplitterMouseDown,

    // 媒体库
    works,
    isLoadingWorks,
    loadWorks,
    audioFiles,
    handleAddFolder,
    handleAddMediaLibrary,
    handleAddFoldersByPath,
    handleDeleteWork,

    // 收藏
    favoriteIds,
    showOnlyFavorites,
    handleToggleFavorite,
    isFavorite,
    handleToggleFavoritesFilter,

    // 书签
    bookmarks,
    addBookmark,
    updateBookmark,
    deleteBookmark,
    hasBookmarkAtTime,

    // 文件夹分组
    folderGroups,
    activeGroupId,
    setActiveGroupId,
    groupWorkCounts,
    createGroup,
    renameGroup,
    deleteGroup,
    setWorkGroup,

    // 批量选择
    bulkMode,
    toggleBulkMode,
    bulkSelectedIds,
    bulkSelectedCount,
    bulkAllSelected,
    toggleBulkSelect,
    selectAllBulk,
    clearBulkSelection,
    handleBulkFavorite,
    handleBulkDelete,
    handleBulkMoveToGroup,

    // 筛选
    cvFilter,
    circleFilter,
    tagFilter,
    tagFilterMode,
    setTagFilterMode,
    allCVs,
    allCircles,
    allTags,
    filteredWorks,
    handleFilterChange,
    handleClearFilter,
    handleToggleTagFilter,

    // 排序
    librarySortBy,
    librarySortOrder,
    handleLibrarySortChange,

    // 翻译
    handleTranslate,
    handleTranslateBatch,
    getTranslatedText,
    isTranslated,
    isTranslating,
    isAnyTranslating,
    handleToggleTranslate,
    hasTranslation,

    // 播放队列
    playQueue,
    queueIndex,
    loopMode,
    shuffle,
    showQueuePanel,
    setShowQueuePanel,
    handlePlayFromQueue,
    handleAddToQueue,
    handlePlayNext,
    handleRemoveFromQueue,
    handleClearQueue,
    handleReorderQueue,
    handleToggleLoopMode,
    handleToggleShuffle,
    handleToggleQueuePanel,

    // 字幕
    subtitleOptions,
    selectedSubtitleIndex,
    handleSelectSubtitle,
    handleAddSubtitleFile,

    // 播放控制
    playingWork,
    currentAudio,
    currentCues,
    duration,
    pendingSeek,
    selectionAutoPlay,
    handleSelectAudio,
    handleTimeUpdate,
    handleReady,
    handleSeek,
    handlePrevAudio,
    handleNextAudio,
    handleFinish,

    // 在线作品
    handleSelectOnlineWork,
    handleReloadOnlineTracks,

    // 元数据
    handleEditMetadata,
    handleRefreshMetadata,

    // 沉浸式
    isImmersive,
    handleCloseImmersive,
    handlePlayerCoverClickWrapped,

    // 字幕刷新
    handleRefreshSubtitles,

    // 播放列表
    addToPlaylistTarget,
    handleCloseAddToPlaylist,
    handlePlayPlaylistItem,
    handleNavigateToWorkFromPlaylist,
    handlePlayPlaylist,
    handleAddPlaylistToQueue,
    handleOpenAddToPlaylistForAudio,

    // 发现页筛选
    handleFilterCVInDiscover,
    handleFilterTagInDiscover,
    handleCircleClickInDiscover,

    // 全局搜索
    handleGlobalSearchSelectWork,
    handleGlobalSearchPlayAudio,
    handleGlobalSearchSelectPlaylist,
    handleGlobalSearchSelectOnlineWork,

    // 作品画集
    galleryImages,
    loadingGallery,
    lightboxIndex,
    isLightboxOpen,
    openLightbox,
    closeLightbox,
    nextLightboxImage,
    prevLightboxImage,
    setLightboxIndex,

    // 剧情章节
    chapters,
    activeChapter,
    seekToChapter,
    addCustomChapter,
    deleteCustomChapter,

    // 音声台本与随行剧场
    scriptFiles,
    selectedScriptPath,
    setSelectedScriptPath,
    rawScriptText,
    scriptLines,
    loadingScript,
    theaterMode,
    setTheaterMode,
    autoCruise,
    setAutoCruise,
    scriptFontSize,
    setScriptFontSize,
    activeScriptLineIndex,
    isUserScrollingScript,
    handleUserScrollScript,
    handleResumeScriptSync,
    handleImportScriptFile,
    handleCopyScriptLine,

    // 声优宇宙星盘
    isSeiyuuProfileOpen,
    activeSeiyuuCV,
    seiyuuProfileData,
    openSeiyuuProfile,
    closeSeiyuuProfile,
    handleStartSeiyuuRadio,
    handleFilterThisCV,

    // 声态异构变体相关
    variantAnalysis,
    hasTrackVariants,
    currentTrackVariant,
    currentVariantInfo,
    siblingTrackVariants,
    activeSiblingVariants,
    collapseVariants,
    toggleCollapseVariants,
    isVariantCompareOpen,
    isVariantModalOpen,
    variantCompareTarget,
    openVariantCompareModal,
    openVariantModal,
    closeVariantCompareModal,
    closeVariantModal,
    handleHotSwapVariant,
  } = useAppState()

  const [isDragOver, setIsDragOver] = useState(false)
  const dragCounter = useRef(0)

  const [updateInfo, setUpdateInfo] = useState(null)
  const [showUpdateModal, setShowUpdateModal] = useState(false)
  const [playerIsPlaying, setPlayerIsPlaying] = useState(false)
  // SettingsModal 自带关闭淡出动画（isVisible 延迟隐藏），首次打开后保持挂载；
  // 在首次打开之前不渲染其懒加载组件，让分包真正延后到需要时/空闲预加载时再取。
  const [settingsEverOpened, setSettingsEverOpened] = useState(false)

  useEffect(() => {
    if (showSettingsModal) setSettingsEverOpened(true)
  }, [showSettingsModal])

  // 首屏渲染完成后在空闲时段按顺序预加载懒加载分包（本地资产，不阻塞首屏/不改变交互效果）
  useEffect(() => {
    let cancelled = false
    const timers = []
    const run = () => {
      if (cancelled) return
      let delay = 0
      LAZY_PRELOADERS.forEach((load) => {
        const timer = setTimeout(() => {
          if (!cancelled) Promise.resolve(load()).catch(() => {})
        }, delay)
        timers.push(timer)
        delay += 70
      })
    }
    let idleId = null
    let fallbackTimer = null
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(run, { timeout: 2000 })
    } else {
      fallbackTimer = setTimeout(run, 1200)
    }
    return () => {
      cancelled = true
      timers.forEach(clearTimeout)
      if (idleId != null) {
        try { window.cancelIdleCallback?.(idleId) } catch (_) {}
      }
      if (fallbackTimer) clearTimeout(fallbackTimer)
    }
  }, [])

  useEffect(() => {
    if (!window.electronAPI?.onUpdateAvailable) return
    const cleanup = window.electronAPI.onUpdateAvailable((info) => {
      if (info?.hasUpdate) {
        setUpdateInfo(info)
        setShowUpdateModal(true)
      }
    })
    return () => {
      cleanup?.()
    }
  }, [])

  const handleOpenUpdateModal = useCallback((info) => {
    setUpdateInfo(info)
    setShowUpdateModal(true)
  }, [])

  const handleShowGalleryTab = useCallback(() => setRightTab('gallery'), [setRightTab])

  // 当前曲目的书签数量只在书签/曲目变化时重算，不随播放进度每帧过滤数组
  const currentTrackBookmarkCount = useMemo(() => {
    if (!playingWork || !currentAudio) return 0
    return bookmarks.filter((b) => b.workId === playingWork.id && b.audioPath === currentAudio.path).length
  }, [bookmarks, playingWork, currentAudio])

  // 书签命中高亮：只订阅“当前时间是否落在某个书签附近”这个布尔值，
  // 平时进度 tick 不会让 App 重渲染，只有经过书签（或离开书签）时才更新一次按钮状态。
  const hasCurrentBookmarkNow = usePlaybackSelector((time) => {
    if (!playingWork || !currentAudio) return false
    return hasBookmarkAtTime(playingWork.id, currentAudio.path, time)
  })

  const handleDragEnter = useCallback((e) => {
    e.preventDefault()
    e.stopPropagation()
    dragCounter.current++
    if (e.dataTransfer.types.includes('Files')) {
      setIsDragOver(true)
    }
  }, [])

  const handleDragLeave = useCallback((e) => {
    e.preventDefault()
    e.stopPropagation()
    dragCounter.current--
    if (dragCounter.current <= 0) {
      setIsDragOver(false)
      dragCounter.current = 0
    }
  }, [])

  const handleDragOver = useCallback((e) => {
    e.preventDefault()
    e.stopPropagation()
  }, [])

  const handleDrop = useCallback((e) => {
    e.preventDefault()
    e.stopPropagation()
    setIsDragOver(false)
    dragCounter.current = 0

    const files = e.dataTransfer.files
    if (!files || files.length === 0) return

    const folderPaths = []
    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      if (file.path) {
        folderPaths.push(file.path)
      }
    }

    if (folderPaths.length > 0) {
      // 拖入的目录先向主进程授权只读访问，再进入扫描
      Promise.resolve(window.electronAPI?.grantReadAccess?.(folderPaths))
        .then(() => handleAddFoldersByPath(folderPaths))
        .catch(() => handleAddFoldersByPath(folderPaths))
    }
  }, [handleAddFoldersByPath])

  const favoriteFilteredWorks = useMemo(() => {
    return filteredWorks.filter(work => favoriteIds.has(work.id))
  }, [filteredWorks, favoriteIds])

  const lyricSubtitleStyle = useMemo(() => ({
    fontSize: settings.subtitleLyricFontSize || 14,
    color: settings.subtitleLyricColor || '#e8e6e3',
    activeColor: settings.subtitleLyricActiveColor || '#c96442',
    fontWeight: settings.subtitleLyricFontWeight || 400,
    shadow: settings.subtitleLyricShadow !== false,
    shadowBlur: settings.subtitleLyricShadowBlur || 2,
  }), [
    settings.subtitleLyricFontSize,
    settings.subtitleLyricColor,
    settings.subtitleLyricActiveColor,
    settings.subtitleLyricFontWeight,
    settings.subtitleLyricShadow,
    settings.subtitleLyricShadowBlur,
  ])

  const immersiveSubtitleStyle = useMemo(() => ({
    fontSize: settings.subtitleImmersiveFontSize || 22,
    activeFontSize: settings.subtitleImmersiveActiveFontSize || 34,
    color: settings.subtitleImmersiveColor || '#ffffff',
    activeColor: settings.subtitleImmersiveActiveColor || '#ffffff',
    fontWeight: settings.subtitleImmersiveFontWeight || 50,
    shadow: settings.subtitleImmersiveShadow !== false,
    shadowBlur: settings.subtitleImmersiveShadowBlur || 4,
  }), [
    settings.subtitleImmersiveFontSize,
    settings.subtitleImmersiveActiveFontSize,
    settings.subtitleImmersiveColor,
    settings.subtitleImmersiveActiveColor,
    settings.subtitleImmersiveFontWeight,
    settings.subtitleImmersiveShadow,
    settings.subtitleImmersiveShadowBlur,
  ])

  const handleCloseDetail = useCallback(() => {
    setSelectedWork(null)
  }, [setSelectedWork])

  const handleFilterCV = useCallback((cv) => {
    handleFilterChange('cv', cv)
  }, [handleFilterChange])

  const handleFilterTag = useCallback((tag) => {
    handleFilterChange('tag', tag)
  }, [handleFilterChange])

  const handleCircleClick = useCallback((circle) => {
    handleFilterChange('circle', circle)
  }, [handleFilterChange])

  const [showTagManager, setShowTagManager] = useState(false)

  const {
    allTags: allTagsWithMeta,
    loading: tagsLoading,
    loadTags,
    setTagColor,
    renameTag,
    mergeTags,
    deleteTag,
    addTagToWork,
    removeTagFromWork,
    batchAddTags,
    batchRemoveTags,
    getTagColor,
  } = useTags({
    onToast: showToast,
    // 标签重命名/合并/删除会改动 db 中的作品，必须回读作品列表
    onRefreshWorks: loadWorks,
  })

  const handleOpenTagManager = useCallback(() => {
    setShowTagManager(true)
  }, [])

  const handleCloseTagManager = useCallback(() => {
    setShowTagManager(false)
  }, [])

  const selectedWorkIsFavorite = useMemo(() => {
    return isFavorite(selectedWork?.id)
  }, [isFavorite, selectedWork?.id])

  const handleOpenDownloadModal = useCallback(() => {
    setShowDownloadModal(true)
  }, [])

  const handleCloseQueuePanel = useCallback(() => {
    setShowQueuePanel(false)
  }, [setShowQueuePanel])

  const handleCloseSettings = useCallback(() => {
    setShowSettingsModal(false)
  }, [])

  const handleCloseDownloadModal = useCallback(() => {
    setShowDownloadModal(false)
  }, [])

  const handleNavigateToDownload = useCallback(() => {
    setCurrentView('download')
  }, [setCurrentView])

  const handleCloseGlobalSearch = useCallback(() => {
    setShowGlobalSearch(false)
  }, [])

  const handleOpenGlobalSearch = useCallback(() => {
    setShowGlobalSearch(true)
  }, [setShowGlobalSearch])

  const handleContinueListenLast = useCallback(() => {
    if (lastPlayedAudio) {
      handleContinueListen(lastPlayedAudio)
    }
  }, [lastPlayedAudio, handleContinueListen])

  // ===== Android 返回键 / 返回手势统一入口 =====
  // 始终只注册一个原生 backButton 监听：先交给 backStack 中按优先级排列的处理器（弹窗 → 沉浸页 →
  // 详情页/目录/播放列表子页 → 二级页面 → 底部标签页），全部未消费时才退到后台（保留播放）。
  // v1.58 只在弹窗打开时注册监听，导致详情页、目录页、最近播放、下载管理、使用报告、播放列表详情
  // 等页面上按系统返回没有任何反应。
  useEffect(() => {
    if (!Capacitor.isNativePlatform?.()) return undefined
    if (typeof CapacitorApp?.addListener !== 'function') return undefined
    let cancelled = false
    let handle = null
    const goBackground = () => {
      const minimize = CapacitorApp.minimizeApp
      if (typeof minimize === 'function') {
        try {
          Promise.resolve(minimize.call(CapacitorApp)).catch(() => {
            try { CapacitorApp.exitApp?.() } catch (_) {}
          })
          return
        } catch (_) {}
      }
      try { CapacitorApp.exitApp?.() } catch (_) {}
    }
    const onBackButton = () => {
      const consumed = runBackHandlers()
      console.info(`[back] 系统返回: ${consumed ? '已由页面/弹层消费' : '无页面处理器命中，退到后台'} handlers=${JSON.stringify(backHandlerSnapshots())}`)
      if (consumed) return
      goBackground()
    }
    window.__lingyinBackSnapshots = backHandlerSnapshots
    try {
      const p = CapacitorApp.addListener('backButton', onBackButton)
      Promise.resolve(p).then((h) => {
        if (cancelled) { try { h?.remove?.() } catch (_) {} }
        else handle = h
      }).catch(() => {})
    } catch (_) {}
    return () => {
      cancelled = true
      try { handle?.remove?.() } catch (_) {}
    }
  }, [])

  // 顶层浮层：优先级高于页面级返回（同优先级下后注册的先执行）
  useBackHandler(() => { handleCloseImmersive?.(); return true }, { enabled: isImmersive, priority: 100 })
  useBackHandler(() => { setShowUpdateModal(false); return true }, { enabled: showUpdateModal, priority: 98 })
  useBackHandler(() => { handleCloseSettings?.(); return true }, { enabled: showSettingsModal, priority: 96 })
  useBackHandler(() => { setShowTagManager(false); return true }, { enabled: showTagManager, priority: 96 })
  useBackHandler(() => { handleCloseGlobalSearch?.(); return true }, { enabled: showGlobalSearch, priority: 96 })
  useBackHandler(() => { handleCloseDownloadModal?.(); return true }, { enabled: showDownloadModal, priority: 96 })
  useBackHandler(() => { closeLightbox?.(); return true }, { enabled: isLightboxOpen, priority: 94 })
  useBackHandler(() => { handleCloseAddToPlaylist?.(); return true }, { enabled: !!addToPlaylistTarget, priority: 92 })
  useBackHandler(() => { closeSeiyuuProfile?.(); return true }, { enabled: isSeiyuuProfileOpen, priority: 92 })
  useBackHandler(() => {
    closeVariantCompareModal?.()
    closeVariantModal?.()
    return true
  }, { enabled: isVariantModalOpen || isVariantCompareOpen, priority: 92 })
  useBackHandler(() => { handleCloseQueuePanel?.(); return true }, { enabled: showQueuePanel, priority: 90 })

  // 作品详情：仅当详情在当前页面真正可见时才消费返回（先退出详情回到列表，再次返回才回到上一级）。
  // 其它页面（更多/最近播放/下载管理/播放列表等）即使还记着 selectedWork，也不能吞掉返回键。
  const isWorkDetailVisible = !!selectedWork && (
    currentView === 'library' ||
    currentView === 'favorites' ||
    (currentView === 'discover' && !!selectedWork.isOnline)
  )
  useBackHandler(() => { handleCloseDetail?.(); return true }, { enabled: isWorkDetailVisible, priority: 40 })

  // 页面级：更多中心的子页面返回「更多」；收藏返回「我的库」；其它底部标签返回「我的库」
  useBackHandler(() => { setCurrentView('more'); return true }, {
    enabled: currentView === 'recent-plays' || currentView === 'download' || currentView === 'annual-report',
    priority: 30,
  })
  useBackHandler(() => { setCurrentView('library'); return true }, {
    enabled: currentView === 'favorites',
    priority: 22,
  })
  useBackHandler(() => { setCurrentView('library'); return true }, {
    enabled: currentView === 'discover' || currentView === 'playlist' || currentView === 'more',
    priority: 10,
  })

  // 共享的布局 props（LibraryLayout 和 DiscoverLayout 共用部分）
  const commonLayoutProps = useMemo(() => ({
    // 播放相关
    audioFiles,
    currentAudio,
    cues: currentCues,
    onSeek: handleSeek,
    // 字幕相关
    subtitleOptions,
    selectedSubtitleIndex,
    onSelectSubtitle: handleSelectSubtitle,
    onAddSubtitleFile: handleAddSubtitleFile,
    onToggleTranslate: handleToggleTranslate,
    hasTranslation,
    subtitleFontSize: settings.subtitleFontSize,
    subtitleStyleSettings: lyricSubtitleStyle,
    // 翻译相关
    onTranslate: handleTranslate,
    onTranslateBatch: handleTranslateBatch,
    getTranslatedText,
    isTranslated,
    isTranslating,
    isAnyTranslating,
    // 元数据相关
    onEditMetadata: handleEditMetadata,
    onRefreshMetadata: handleRefreshMetadata,
    onRefreshSubtitles: handleRefreshSubtitles,
    // 播放操作相关
    onAddToPlaylist: handleOpenAddToPlaylistForAudio,
    onAddToQueue: handleAddToQueue,
    onPlayNext: handlePlayNext,
    // 作品相关
    selectedWork,
    isFavorite: selectedWorkIsFavorite,
    onToggleFavorite: handleToggleFavorite,
    onCloseDetail: handleCloseDetail,
    contentAreaRef,
    // 书签相关
    bookmarks,
    onAddBookmark: addBookmark,
    onUpdateBookmark: updateBookmark,
    onDeleteBookmark: deleteBookmark,
    // 右侧面板
    rightPanelWidth,
    onSplitterMouseDown: handleSplitterMouseDown,
    rightTab,
    onTabChange: setRightTab,
    // 筛选相关
    onFilterCV: handleFilterCV,
    onFilterTag: handleFilterTag,
    onToggleTagFilter: handleToggleTagFilter,
    onCircleClick: handleCircleClick,
    activeCV: cvFilter,
    activeTag: tagFilter,
    tagFilterMode,
    onTagFilterModeChange: setTagFilterMode,
    allTagsForFilter: allTags,
    // 标签操作
    onAddTagToWork: addTagToWork,
    onRemoveTagFromWork: removeTagFromWork,
    allTagsWithMeta: allTagsWithMeta,
    getTagColor,
    onOpenTagManager: handleOpenTagManager,
    // 设置
    settings,
    // 画集相关
    galleryImages,
    loadingGallery,
    onOpenLightbox: openLightbox,
    // 章节相关
    chapters,
    activeChapter,
    duration,
    onSeekToChapter: seekToChapter,
    onAddCustomChapter: addCustomChapter,
    onDeleteCustomChapter: deleteCustomChapter,
    // 音声台本与随行剧场
    scriptFiles,
    selectedScriptPath,
    onSelectScriptPath: setSelectedScriptPath,
    scriptLines,
    rawScriptText,
    loadingScript,
    theaterMode,
    onToggleTheaterMode: () => setTheaterMode((prev) => !prev),
    autoCruise,
    onToggleAutoCruise: () => setAutoCruise((prev) => !prev),
    scriptFontSize,
    onChangeScriptFontSize: setScriptFontSize,
    activeScriptLineIndex,
    isUserScrollingScript,
    onUserScrollScript: handleUserScrollScript,
    onResumeScriptSync: handleResumeScriptSync,
    onImportScript: handleImportScriptFile,
    onCopyScriptLine: handleCopyScriptLine,
    // 声优星盘与系列相关
    onOpenSeiyuuProfile: openSeiyuuProfile,
    // 声态异构变体相关
    variantAnalysis,
    collapseVariants,
    onToggleCollapseVariants: toggleCollapseVariants,
    onHotSwapVariant: handleHotSwapVariant,
    // 全局搜索（手机/平板头部按钮入口）
    onOpenGlobalSearch: handleOpenGlobalSearch,
  }), [
    audioFiles, currentAudio, currentCues, handleSeek,
    subtitleOptions, selectedSubtitleIndex, handleSelectSubtitle, handleAddSubtitleFile,
    handleToggleTranslate, hasTranslation, settings.subtitleFontSize, lyricSubtitleStyle,
    handleTranslate, handleTranslateBatch, getTranslatedText, isTranslated, isTranslating, isAnyTranslating,
    handleEditMetadata, handleRefreshMetadata, handleRefreshSubtitles,
    handleOpenAddToPlaylistForAudio, handleAddToQueue, handlePlayNext,
    selectedWork, selectedWorkIsFavorite, handleToggleFavorite, handleCloseDetail,
    bookmarks, addBookmark, updateBookmark, deleteBookmark,
    rightPanelWidth, handleSplitterMouseDown, rightTab, setRightTab,
    handleFilterCV, handleFilterTag, handleToggleTagFilter, handleCircleClick, cvFilter, tagFilter,
    tagFilterMode, allTags, allTagsWithMeta, addTagToWork, removeTagFromWork, getTagColor,
    handleOpenTagManager,
    handleOpenGlobalSearch,
    settings,
    galleryImages, loadingGallery, openLightbox,
    chapters, activeChapter, duration, seekToChapter, addCustomChapter, deleteCustomChapter,
    scriptFiles, selectedScriptPath, setSelectedScriptPath, scriptLines, rawScriptText, loadingScript,
    theaterMode, setTheaterMode, autoCruise, setAutoCruise, scriptFontSize, setScriptFontSize,
    activeScriptLineIndex, isUserScrollingScript, handleUserScrollScript, handleResumeScriptSync,
    handleImportScriptFile, handleCopyScriptLine,
    openSeiyuuProfile,
    variantAnalysis, collapseVariants, toggleCollapseVariants, handleHotSwapVariant,
  ])

  return (
    <ErrorBoundary>
      <div
        className={`app-container${isDragOver ? ' drag-over' : ''}`}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
      >
        <div className="title-bar">
          <span className="title-bar-text">聆音 · 沉浸式 ASMR 音声播放器</span>
          <div className="window-controls">
            <button className="window-btn minimize-btn" onClick={() => window.electronAPI.windowMinimize()} title="最小化">
              <svg viewBox="0 0 12 12" width="12" height="12">
                <rect x="2" y="5.5" width="8" height="1" fill="currentColor" />
              </svg>
            </button>
            <button className="window-btn maximize-btn" onClick={() => window.electronAPI.windowMaximize()} title="最大化">
              <svg viewBox="0 0 12 12" width="12" height="12">
                <rect x="2.5" y="2.5" width="7" height="7" fill="none" stroke="currentColor" strokeWidth="1" />
              </svg>
            </button>
            <button className="window-btn close-btn" onClick={() => window.electronAPI.windowClose()} title="关闭">
              <svg viewBox="0 0 12 12" width="12" height="12">
                <path d="M2 2 L10 10 M10 2 L2 10" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>
        <div className="app-main">
        <LeftNavBar
          currentView={currentView}
          onViewChange={setCurrentView}
          onOpenSettings={handleOpenSettings}
          onOpenTagManager={handleOpenTagManager}
          lastPlayedAudio={lastPlayedAudio}
          onContinueListen={handleContinueListenLast}
        />

        <div className="right-content-area">
      {currentView === 'library' && (
        <LibraryLayout
          {...commonLayoutProps}
          filteredWorks={filteredWorks}
          allWorks={works}
          isLoadingWorks={isLoadingWorks}
          onSelectWork={handleSelectWork}
          onAddFolder={handleAddFolder}
          onAddMediaLibrary={handleAddMediaLibrary}
          cvFilter={cvFilter}
          circleFilter={circleFilter}
          onFilterChange={handleFilterChange}
          allCVs={allCVs}
          allCircles={allCircles}
          onOpenSettings={handleOpenSettings}
          onDeleteWork={handleDeleteWork}
          viewMode={viewMode}
          onViewModeChange={handleViewModeChange}
          showOnlyFavorites={showOnlyFavorites}
          onToggleFavoritesFilter={handleToggleFavoritesFilter}
          favoriteIds={favoriteIds}
          onToggleFavorite={handleToggleFavorite}
          folderGroups={folderGroups}
          activeGroupId={activeGroupId}
          onGroupChange={setActiveGroupId}
          onCreateGroup={createGroup}
          onRenameGroup={renameGroup}
          onDeleteGroup={deleteGroup}
          onSetWorkGroup={setWorkGroup}
          groupWorkCounts={groupWorkCounts}
          onSelectAudio={handleSelectAudio}
          onDownload={handleOpenDownloadModal}
          onReloadTracks={() => handleReloadOnlineTracks(selectedWork)}
          isFavoritesView={false}
          bulkMode={bulkMode}
          bulkSelectedIds={bulkSelectedIds}
          onToggleBulkMode={toggleBulkMode}
          onToggleBulkSelect={toggleBulkSelect}
          onSelectAllBulk={selectAllBulk}
          onClearBulkSelection={clearBulkSelection}
          onBulkFavorite={handleBulkFavorite}
          onBulkDelete={handleBulkDelete}
          onBulkMoveToGroup={handleBulkMoveToGroup}
          sortBy={librarySortBy}
          sortOrder={librarySortOrder}
          onSortChange={handleLibrarySortChange}
        />
      )}
      {currentView === 'favorites' && (
        <LibraryLayout
          {...commonLayoutProps}
          filteredWorks={favoriteFilteredWorks}
          allWorks={works}
          isLoadingWorks={isLoadingWorks}
          onSelectWork={handleSelectWork}
          onAddFolder={handleAddFolder}
          onAddMediaLibrary={handleAddMediaLibrary}
          cvFilter={cvFilter}
          circleFilter={circleFilter}
          onFilterChange={handleFilterChange}
          allCVs={allCVs}
          allCircles={allCircles}
          onOpenSettings={handleOpenSettings}
          onDeleteWork={handleDeleteWork}
          viewMode={viewMode}
          onViewModeChange={handleViewModeChange}
          showOnlyFavorites={true}
          onToggleFavoritesFilter={handleToggleFavoritesFilter}
          favoriteIds={favoriteIds}
          onToggleFavorite={handleToggleFavorite}
          folderGroups={folderGroups}
          activeGroupId={activeGroupId}
          onGroupChange={setActiveGroupId}
          onCreateGroup={createGroup}
          onRenameGroup={renameGroup}
          onDeleteGroup={deleteGroup}
          onSetWorkGroup={setWorkGroup}
          groupWorkCounts={groupWorkCounts}
          onSelectAudio={handleSelectAudio}
          onDownload={handleOpenDownloadModal}
          onReloadTracks={() => handleReloadOnlineTracks(selectedWork)}
          isFavoritesView={true}
          bulkMode={bulkMode}
          bulkSelectedIds={bulkSelectedIds}
          onToggleBulkMode={toggleBulkMode}
          onToggleBulkSelect={toggleBulkSelect}
          onSelectAllBulk={selectAllBulk}
          onClearBulkSelection={clearBulkSelection}
          onBulkFavorite={handleBulkFavorite}
          onBulkDelete={handleBulkDelete}
          onBulkMoveToGroup={handleBulkMoveToGroup}
          sortBy={librarySortBy}
          sortOrder={librarySortOrder}
          onSortChange={handleLibrarySortChange}
        />
      )}
      {currentView === 'discover' && (
        <DiscoverLayout
          {...commonLayoutProps}
          allWorks={works}
          discoverViewRef={discoverViewRef}
          onSelectWork={handleSelectOnlineWork}
          onFilterCV={handleFilterCVInDiscover}
          onFilterTag={handleFilterTagInDiscover}
          onCircleClick={handleCircleClickInDiscover}
          activeCV={''}
          activeTag={''}
          onDownload={handleOpenDownloadModal}
          onReloadTracks={() => handleReloadOnlineTracks(selectedWork)}
          onSelectAudio={handleSelectAudio}
        />
      )}
      {currentView === 'annual-report' && (
        <Suspense fallback={null}>
          <div className="report-view">
            <UsageReport />
          </div>
        </Suspense>
      )}

      {currentView === 'download' && (
        <Suspense fallback={null}>
          <div className="download-view-wrapper">
            <DownloadView
              onToast={showToast}
              onOpenSettings={handleOpenSettings}
            />
          </div>
        </Suspense>
      )}

      {currentView === 'playlist' && (
        <Suspense fallback={null}>
          <PlaylistView
            onPlayItem={handlePlayPlaylistItem}
            onNavigateToWork={handleNavigateToWorkFromPlaylist}
            onPlayAll={handlePlayPlaylist}
            onAddAllToQueue={handleAddPlaylistToQueue}
            onToast={showToast}
          />
        </Suspense>
      )}

      {currentView === 'recent-plays' && (
        <Suspense fallback={null}>
          <div className="recent-plays-wrapper">
            <RecentPlaysView
              works={works}
              onSelectWork={handleSelectWork}
              onAutoPlay={handleRecentPlayAutoPlay}
              onContinueListen={handleContinueListen}
              onToast={showToast}
            />
          </div>
        </Suspense>
      )}

      {currentView === 'more' && (
        <Suspense fallback={null}>
          <MoreView
            onNavigate={setCurrentView}
            onOpenTagManager={handleOpenTagManager}
            onOpenSettings={handleOpenSettings}
          />
        </Suspense>
      )}

      {toasts.length > 0 && (
        <div className="toast-container">
          {toasts.map(toast => (
            <Toast key={toast.id} message={toast.message} type={toast.type} onClose={() => removeToast(toast.id)} />
          ))}
        </div>
      )}

      {/* 全局播放栏 - 常驻底部 */}
      {currentAudio && (
        <div className="global-player-bar">
          <AudioPlayer
            ref={playerRef}
            audioPath={currentAudio?.path}
            title={currentAudio?.name}
            cover={playingWork?.cover}
            onTimeUpdate={handleTimeUpdate}
            onReady={handleReady}
            onPlayingChange={setPlayerIsPlaying}
            onFinish={handleFinish}
            onPrev={handlePrevAudio}
            onNext={handleNextAudio}
            workId={playingWork?.id}
            waveformHeight={settings.waveformHeight}
            defaultVolume={settings.defaultVolume}
            skipSeconds={settings.skipSeconds || 5}
            resumeTime={pendingSeek && pendingSeek.path === currentAudio?.path ? pendingSeek.time : null}
            autoPlayOnLoad={selectionAutoPlay}
            onToggleImmersive={handlePlayerCoverClickWrapped}
            onToast={showToast}
            queue={playQueue}
            queueIndex={queueIndex}
            loopMode={loopMode}
            shuffle={shuffle}
            showQueuePanel={showQueuePanel}
            onToggleQueue={handleToggleQueuePanel}
            onToggleLoop={handleToggleLoopMode}
            onToggleShuffle={handleToggleShuffle}
            onPlayFromQueue={handlePlayFromQueue}
            onRemoveFromQueue={handleRemoveFromQueue}
            onClearQueue={handleClearQueue}
            onReorderQueue={handleReorderQueue}
            onCloseQueuePanel={handleCloseQueuePanel}
            playbackRate={settings.playbackRate}
            onPlaybackRateChange={handlePlaybackRateChange}
            onAddBookmark={addBookmark}
            hasCurrentBookmark={hasCurrentBookmarkNow}
            bookmarkCount={currentTrackBookmarkCount}
            chapters={chapters}
            activeChapter={activeChapter}
            onSeekToChapter={seekToChapter}
            galleryImages={galleryImages}
            onOpenLightbox={openLightbox}
            onToggleGalleryTab={handleShowGalleryTab}
            // 变体
            hasTrackVariants={hasTrackVariants}
            currentTrackVariant={currentTrackVariant || currentVariantInfo}
            siblingTrackVariants={siblingTrackVariants || activeSiblingVariants}
            onOpenVariantCompare={openVariantCompareModal || openVariantModal}
            onHotSwapVariant={handleHotSwapVariant}
          />
        </div>
      )}

      </div>
      </div>

      {isImmersive && playingWork && (
        <Suspense fallback={null}>
          <ImmersiveView
          work={playingWork}
          currentCues={currentCues}
          duration={duration}
          isPlaying={playerIsPlaying}
          subtitleFontSize={settings.subtitleFontSize}
          subtitleStyleSettings={immersiveSubtitleStyle}
          playerRef={playerRef}
          onClose={handleCloseImmersive}
          onPrev={handlePrevAudio}
          onNext={handleNextAudio}
          skipSeconds={settings.skipSeconds || 5}
          hasTranslation={hasTranslation}
          onToggleTranslate={handleToggleTranslate}
          isTranslating={isAnyTranslating}
          playbackRate={settings.playbackRate}
          onPlaybackRateChange={handlePlaybackRateChange}
          onAddBookmark={addBookmark}
          hasCurrentBookmark={hasCurrentBookmarkNow}
          bookmarkCount={currentTrackBookmarkCount}
          galleryImages={galleryImages}
          scriptLines={scriptLines}
          activeScriptLineIndex={activeScriptLineIndex}
          hasTrackVariants={hasTrackVariants}
          currentTrackVariant={currentTrackVariant || currentVariantInfo}
          siblingTrackVariants={siblingTrackVariants || activeSiblingVariants}
          onOpenVariantCompare={openVariantCompareModal || openVariantModal}
            onHotSwapVariant={handleHotSwapVariant}
          />
        </Suspense>
      )}

      {(showSettingsModal || settingsEverOpened) && (
        <Suspense fallback={null}>
          <SettingsModal
            isOpen={showSettingsModal}
            onClose={handleCloseSettings}
            onSave={handleSaveSettings}
            currentSettings={settings}
            defaultTab={settingsDefaultTab}
            onOpenUpdateModal={handleOpenUpdateModal}
            onRefreshLibrary={loadWorks}
            showToast={showToast}
          />
        </Suspense>
      )}

      {showUpdateModal && (
        <Suspense fallback={null}>
          <UpdateModal
            isOpen={showUpdateModal}
            updateInfo={updateInfo}
            onClose={() => setShowUpdateModal(false)}
            showToast={showToast}
            mirrorUrl={settings?.githubMirror}
          />
        </Suspense>
      )}

      {showTagManager && (
        <Suspense fallback={null}>
          <TagManagerModal
            isOpen={showTagManager}
            onClose={handleCloseTagManager}
            allTags={allTagsWithMeta}
            loading={tagsLoading}
            onSetColor={setTagColor}
            onRename={renameTag}
            onMerge={mergeTags}
            onDelete={deleteTag}
            onRefresh={loadTags}
          />
        </Suspense>
      )}

      {showDownloadModal && selectedWork && selectedWork.isOnline && (
        <Suspense fallback={null}>
          <DownloadModal
            work={selectedWork}
            onClose={handleCloseDownloadModal}
            onNavigateToDownload={handleNavigateToDownload}
          />
        </Suspense>
      )}

      {showGlobalSearch && (
        <Suspense fallback={null}>
          <GlobalSearchModal
            isOpen={showGlobalSearch}
            onClose={handleCloseGlobalSearch}
            works={works}
            currentAudio={currentAudio}
            currentWork={selectedWork}
            favoriteIds={favoriteIds}
            onSelectWork={handleGlobalSearchSelectWork}
            onPlayAudio={handleGlobalSearchPlayAudio}
            onSelectPlaylist={handleGlobalSearchSelectPlaylist}
            onSelectOnlineWork={handleGlobalSearchSelectOnlineWork}
          />
        </Suspense>
      )}

      {addToPlaylistTarget && (
        <Suspense fallback={null}>
          <AddToPlaylistModal
            target={addToPlaylistTarget}
            onClose={handleCloseAddToPlaylist}
            onToast={showToast}
          />
        </Suspense>
      )}

      {isLightboxOpen && (
        <Suspense fallback={null}>
          <LightboxModal
            images={galleryImages}
            currentIndex={lightboxIndex}
            isOpen={isLightboxOpen}
            onClose={closeLightbox}
            onSelectIndex={setLightboxIndex}
          />
        </Suspense>
      )}

      {isSeiyuuProfileOpen && (
        <Suspense fallback={null}>
          <SeiyuuProfileModal
            isOpen={isSeiyuuProfileOpen}
            onClose={closeSeiyuuProfile}
            profileData={seiyuuProfileData}
            onStartRadio={handleStartSeiyuuRadio}
            onFilterThisCV={handleFilterThisCV}
            onSelectWork={handleSelectWork}
          />
        </Suspense>
      )}
      {(isVariantModalOpen || isVariantCompareOpen) && (
        <Suspense fallback={null}>
          <VariantComparisonModal
            isOpen={isVariantModalOpen || isVariantCompareOpen}
            onClose={closeVariantModal || closeVariantCompareModal}
            currentAudio={currentAudio}
            currentTrack={currentAudio}
            currentVariant={currentTrackVariant || currentVariantInfo}
            targetVariant={variantCompareTarget}
            variantGroup={variantAnalysis?.sceneGroupMap?.get(currentAudio?.path)}
            onHotSwap={handleHotSwapVariant}
            onSelectTrack={(track) => {
              handleHotSwapVariant(track)
              if (closeVariantModal) closeVariantModal()
              if (closeVariantCompareModal) closeVariantCompareModal()
            }}
          />
        </Suspense>
      )}

      {isDragOver && (
        <div className="drag-drop-overlay">
          <div className="drag-drop-content">
            <div className="drag-drop-icon">
              <svg viewBox="0 0 48 48" width="64" height="64" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M24 4v24m0 0l-8-8m8 8l8-8" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M8 36v4a4 4 0 004 4h24a4 4 0 004-4v-4" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <div className="drag-drop-title">释放以添加到媒体库</div>
            <div className="drag-drop-desc">拖拽文件夹到此处，自动扫描并添加音声作品</div>
          </div>
        </div>
      )}
      </div>
    </ErrorBoundary>
  )
}
