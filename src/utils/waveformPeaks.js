// 从解码后的音频通道数据抽取等宽峰值，供 WaveSurfer 预渲染波形使用。
// 保留最大绝对值样本的正负号（与 WaveSurfer 自身 exportPeaks 的口径一致）。

export function computeChannelPeaks(channelDataList, peakCount = 4000) {
  const count = Math.max(1, peakCount | 0)
  return Array.from(channelDataList || []).slice(0, 2).map((samples) => {
    const peaks = new Array(count).fill(0)
    const total = samples?.length || 0
    if (total === 0) return peaks
    if (total <= count) {
      for (let i = 0; i < total; i++) {
        const slot = Math.min(count - 1, Math.floor((i * count) / total))
        const value = samples[i]
        if (Math.abs(value) > Math.abs(peaks[slot])) peaks[slot] = value
      }
      return peaks
    }
    const step = total / count
    for (let slot = 0; slot < count; slot++) {
      const start = Math.floor(slot * step)
      const end = slot === count - 1 ? total : Math.floor((slot + 1) * step)
      let best = 0
      let maxAbs = 0
      for (let i = start; i < end; i++) {
        const v = samples[i]
        const abs = v < 0 ? -v : v
        if (abs > maxAbs) {
          maxAbs = abs
          best = v
        }
      }
      peaks[slot] = best
    }
    return peaks
  })
}

export function extractPeaksFromAudioBuffer(decoded, peakCount = 4000) {
  if (!decoded || typeof decoded.getChannelData !== 'function') return []
  const channels = []
  const channelCount = Math.min(2, decoded.numberOfChannels || 0)
  for (let c = 0; c < channelCount; c++) channels.push(decoded.getChannelData(c))
  return computeChannelPeaks(channels, peakCount)
}
