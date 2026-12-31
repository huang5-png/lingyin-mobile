import { useState, useEffect, useCallback, useRef } from 'react'
import { scanFolderImages, resolveWorkGallery, categorizeImage, pathToFileURL, naturalCompare } from '../utils/galleryScanner'

const MAX_GALLERY_CACHE = 50

/**
 * 管理当前作品画集与插画的 Hook
 */
export function useWorkGallery({ work, onToast, preScannedImages = null, isActive = true }) {
  const [galleryImages, setGalleryImages] = useState([])
  const [isLoading, setIsLoading] = useState(false)
  const [lightboxIndex, setLightboxIndex] = useState(-1)
  const isMountedRef = useRef(true)

  // 有界 LRU 内存缓存，避免频繁切换作品重复递归扫描磁盘
  const cacheRef = useRef(new Map())

  useEffect(() => {
    isMountedRef.current = true
    return () => {
      isMountedRef.current = false
    }
  }, [])

  useEffect(() => {
    if (!work) {
      setGalleryImages([])
      setIsLoading(false)
      return
    }

    const cacheKey = `${work.id || work.folderPath || ''}|${work.cover || ''}`

    if (cacheRef.current.has(cacheKey)) {
      const hit = cacheRef.current.get(cacheKey)
      // 刷新 LRU 顺序
      cacheRef.current.delete(cacheKey)
      cacheRef.current.set(cacheKey, hit)
      setGalleryImages(hit)
      setIsLoading(false)
      return
    }

    // 如果已有单次目录扫描产出的本地图片清单，直接同步整合，无需再次递归扫盘
    if (Array.isArray(preScannedImages) && work.folderPath && !work.isOnline) {
      const formatted = preScannedImages.map((img) => {
        const rel = img.relativePath || img.name || ''
        const cat = categorizeImage(img.name || '', rel)
        return {
          id: img.path,
          name: img.name,
          path: img.path,
          relativePath: rel,
          url: pathToFileURL(img.path),
          size: img.size || 0,
          category: cat.key,
          categoryLabel: cat.label,
        }
      }).sort((a, b) => {
        if (a.category === 'cover' && b.category !== 'cover') return -1
        if (b.category === 'cover' && a.category !== 'cover') return 1
        return naturalCompare(a.relativePath, b.relativePath)
      })
      const resolved = resolveWorkGallery(work, formatted)
      if (cacheRef.current.size >= MAX_GALLERY_CACHE) {
        const oldestKey = cacheRef.current.keys().next().value
        if (oldestKey !== undefined) cacheRef.current.delete(oldestKey)
      }
      cacheRef.current.set(cacheKey, resolved)
      setGalleryImages(resolved)
      setIsLoading(false)
      return
    }

    // 未激活画集/沉浸页时，先用封面图占位，延迟磁盘扫描到真正需要时
    if (!isActive && work.folderPath && !work.isOnline) {
      setGalleryImages(resolveWorkGallery(work, []))
      setIsLoading(false)
      return
    }

    let cancelled = false
    setIsLoading(true)

    async function load() {
      try {
        let localImgs = []
        if (work.folderPath && !work.isOnline && window.electronAPI?.readDir) {
          localImgs = await scanFolderImages(work.folderPath)
        }
        if (cancelled || !isMountedRef.current) return

        const resolved = resolveWorkGallery(work, localImgs)
        if (cacheRef.current.size >= MAX_GALLERY_CACHE) {
          const oldestKey = cacheRef.current.keys().next().value
          if (oldestKey !== undefined) cacheRef.current.delete(oldestKey)
        }
        cacheRef.current.set(cacheKey, resolved)
        setGalleryImages(resolved)
      } catch (e) {
        console.warn('useWorkGallery load failed:', e)
      } finally {
        if (!cancelled && isMountedRef.current) {
          setIsLoading(false)
        }
      }
    }

    load()

    return () => {
      cancelled = true
    }
  }, [work?.id, work?.folderPath, work?.cover, work?.isOnline, preScannedImages, isActive])

  const openLightbox = useCallback((index = 0) => {
    setLightboxIndex(index)
  }, [])

  const closeLightbox = useCallback(() => {
    setLightboxIndex(-1)
  }, [])

  const nextImage = useCallback(() => {
    setLightboxIndex((prev) => {
      if (galleryImages.length === 0) return -1
      return (prev + 1) % galleryImages.length
    })
  }, [galleryImages.length])

  const prevImage = useCallback(() => {
    setLightboxIndex((prev) => {
      if (galleryImages.length === 0) return -1
      return (prev - 1 + galleryImages.length) % galleryImages.length
    })
  }, [galleryImages.length])

  return {
    galleryImages,
    isLoading,
    lightboxIndex,
    isLightboxOpen: lightboxIndex >= 0,
    currentLightboxImage: galleryImages[lightboxIndex] || null,
    openLightbox,
    closeLightbox,
    nextImage,
    prevImage,
    setLightboxIndex,
  }
}
