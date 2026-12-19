// 本地音频分析：从录音 Blob 提取特征，给出"流畅度参考分"
// 全部在浏览器本地用 Web Audio API 计算，音频绝不上传
// 注意：这是"流畅度/完整性"参考，不是音素级准确度打分（那需要云端识别）

// 将 Blob 解码为 AudioBuffer；解码失败时立即关闭上下文，避免泄漏
export async function decodeAudio(blob) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)()
  try {
    const arrayBuffer = await blob.arrayBuffer()
    const buffer = await ctx.decodeAudioData(arrayBuffer)
    return { ctx, buffer }
  } catch (e) {
    try { await ctx.close() } catch { /* ignore */ }
    throw e
  }
}

// 计算波形包络（用于绘制），返回归一化到 0-1 的数组，长度 = buckets
export function getWaveform(buffer, buckets = 60) {
  const data = buffer.getChannelData(0)
  const step = Math.floor(data.length / buckets)
  const peaks = []
  for (let i = 0; i < buckets; i++) {
    let max = 0
    const start = i * step
    for (let j = 0; j < step; j++) {
      const v = Math.abs(data[start + j] || 0)
      if (v > max) max = v
    }
    peaks.push(max)
  }
  const top = Math.max(...peaks, 0.001)
  return peaks.map((p) => p / top)
}

// 分析音频特征，返回流畅度参考分与细节；无论成功或抛错都在 finally 关闭 AudioContext
export async function analyzeSpeech(blob, expectedText) {
  const { ctx, buffer } = await decodeAudio(blob)
  try {
    const data = buffer.getChannelData(0)
    const duration = buffer.duration

    // 1) 分帧计算 RMS 能量（每帧 20ms）
    const frameSize = Math.floor(buffer.sampleRate * 0.02)
    const rms = []
    for (let i = 0; i < data.length; i += frameSize) {
      let sum = 0
      let n = 0
      for (let j = i; j < i + frameSize && j < data.length; j++) {
        sum += data[j] * data[j]
        n++
      }
      rms.push(Math.sqrt(sum / (n || 1)))
    }

    // 2) 用最大 RMS 的 12% 作为静音阈值，统计有声帧
    const peak = Math.max(...rms, 0.0001)
    const threshold = peak * 0.12
    const voiced = rms.map((r) => r >= threshold)
    const voicedCount = voiced.filter(Boolean).length
    const speechRatio = voicedCount / (rms.length || 1)

    // 3) 统计停顿次数（有声→无声的转换，且持续 > 100ms 才算一次停顿），需要至少两个帧
    let pauses = 0
    let silentFrames = 0
    for (let i = 1; i < voiced.length; i++) {
      if (voiced[i]) {
        if (silentFrames > 5) pauses++ // >100ms 静音
        silentFrames = 0
      } else {
        silentFrames++
      }
    }

    // 4) 有效发声时长（去掉首尾静音）
    let first = voiced.indexOf(true)
    let last = voiced.lastIndexOf(true)
    if (first < 0) { first = 0; last = 0 }
    const activeDuration = ((last - first + 1) * frameSize) / buffer.sampleRate

    // 5) 响度稳定性：有声帧 RMS 的变异系数（越小越稳定）
    const voicedRms = rms.filter((_, i) => voiced[i])
    const mean = voicedRms.reduce((a, b) => a + b, 0) / (voicedRms.length || 1)
    const variance = voicedRms.reduce((a, b) => a + (b - mean) ** 2, 0) / (voicedRms.length || 1)
    const cv = mean > 0 ? Math.sqrt(variance) / mean : 1

    // 6) 流畅度参考分（0-100）——基于时长合理性、有声占比、停顿、响度稳定
    // 期望时长：按音节粗估（每音节约 0.2-0.3 秒）
    const syllables = Math.max(1, (expectedText || '').replace(/[^a-zA-Z]/g, '').length / 3)
    const expectedMin = Math.max(0.4, syllables * 0.15)
    const expectedMax = Math.max(1.5, syllables * 0.5)
    let durationScore = 100
    if (activeDuration < expectedMin) durationScore = Math.max(30, (activeDuration / expectedMin) * 100)
    else if (activeDuration > expectedMax) durationScore = Math.max(50, 100 - (activeDuration - expectedMax) * 30)

    const ratioScore = Math.min(100, speechRatio * 160) // 有声占比 60%+ 视为满
    const pauseScore = Math.max(30, 100 - pauses * 12) // 停顿越多分越低
    const stabilityScore = Math.max(40, 100 - cv * 60) // 响度越稳分越高

    const score = Math.round(
      durationScore * 0.35 + ratioScore * 0.25 + pauseScore * 0.25 + stabilityScore * 0.15
    )

    return {
      score: Math.max(0, Math.min(100, score)),
      duration: Math.round(duration * 10) / 10,
      activeDuration: Math.round(activeDuration * 10) / 10,
      syllables: Math.round(syllables),
      pauses,
      speechRatio: Math.round(speechRatio * 100),
      waveform: getWaveform(buffer, 60),
      breakdown: [
        { label: '时长合理', value: Math.round(durationScore) },
        { label: '发声连贯', value: Math.round(ratioScore) },
        { label: '停顿节奏', value: Math.round(pauseScore) },
        { label: '响度稳定', value: Math.round(stabilityScore) },
      ],
    }
  } finally {
    try { await ctx.close() } catch { /* ignore */ }
  }
}

// 提示语（依据分数）
export function scoreFeedback(score) {
  if (score >= 85) return { text: '很流畅！发音完整、节奏自然。', tone: 'great' }
  if (score >= 70) return { text: '不错，再注意减少停顿、说得更连贯。', tone: 'good' }
  if (score >= 50) return { text: '有基础，试着一次把词说完，别中断太多。', tone: 'ok' }
  return { text: '再多练几次，先听标准发音再跟读。', tone: 'try' }
}
