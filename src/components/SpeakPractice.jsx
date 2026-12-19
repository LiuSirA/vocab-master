import React, { useState, useRef, useEffect } from 'react'
import { Mic, Square, Play, RotateCcw, Volume2, Activity, ChevronRight, ShieldCheck } from 'lucide-react'
import { getExamples } from '../lib/data.js'
import { speak } from '../lib/speech.js'
import { analyzeSpeech, scoreFeedback } from '../lib/audio.js'

// 口语跟读练习卡片（嵌入学习页的「口语跟读」模式）
// 录音只在本机处理，分析完全离线；卸载/切词时停止录音并释放麦克风
export default function SpeakPractice({ word, rate = 0.85, onNext, isLast = false }) {
  const [recording, setRecording] = useState(false)
  const [audioUrl, setAudioUrl] = useState(null)
  const [analysis, setAnalysis] = useState(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [error, setError] = useState('')

  const recorderRef = useRef(null)
  const streamRef = useRef(null)
  const chunksRef = useRef([])
  const audioUrlRef = useRef(null)
  const aliveRef = useRef(true)
  const wordRef = useRef(word?.w || '')
  wordRef.current = word?.w || ''

  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      try {
        if (recorderRef.current && recorderRef.current.state !== 'inactive') recorderRef.current.stop()
      } catch { /* ignore */ }
      if (streamRef.current) streamRef.current.getTracks().forEach((t) => t.stop())
      if (audioUrlRef.current) URL.revokeObjectURL(audioUrlRef.current)
    }
  }, [])

  function resetRecording() {
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current)
      audioUrlRef.current = null
    }
    setAudioUrl(null)
    setAnalysis(null)
    setError('')
    chunksRef.current = []
  }

  async function startRecording() {
    setError('')
    setAnalysis(null)
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('当前浏览器不支持录音')
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      // 等待权限弹窗期间组件可能已卸载/切词：立即释放麦克风，避免后台静默录音
      if (!aliveRef.current) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      streamRef.current = stream
      const mr = new MediaRecorder(stream)
      recorderRef.current = mr
      chunksRef.current = []
      mr.ondataavailable = (e) => { if (e.data.size) chunksRef.current.push(e.data) }
      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop())
        if (!aliveRef.current) return
        const blob = new Blob(chunksRef.current, { type: mr.mimeType || 'audio/webm' })
        const url = URL.createObjectURL(blob)
        audioUrlRef.current = url
        setAudioUrl(url)
        setAnalyzing(true)
        try {
          const res = await analyzeSpeech(blob, wordRef.current)
          if (aliveRef.current) setAnalysis(res)
        } catch (err) {
          if (aliveRef.current) setError('分析失败：' + (err.message || '未知错误'))
        } finally {
          if (aliveRef.current) setAnalyzing(false)
        }
      }
      mr.start()
      setRecording(true)
    } catch (err) {
      // 已取得麦克风但 MediaRecorder 创建/启动失败时，释放音轨
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop())
        streamRef.current = null
      }
      if (aliveRef.current) {
        setError(err.name === 'NotAllowedError' ? '麦克风权限被拒绝，请在浏览器设置中允许' : (err.message || '无法启动录音'))
      }
    }
  }

  function stopRecording() {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop()
      setRecording(false)
    }
  }

  function finish() {
    if (recording || analyzing) return
    onNext?.(analysis ? analysis.score : null)
  }

  const exs = getExamples(word.w)
  const feedback = analysis ? scoreFeedback(analysis.score) : null

  return (
    <div className="speak-practice">
      <div className="speak-target">
        <div className="st-label">跟读这个单词</div>
        <div className="st-word-row">
          <h2>{word.w}</h2>
          <button className="audio-btn" onClick={() => speak(word.w, rate)} title="标准发音"><Volume2 size={22} /></button>
        </div>
        {word.ph && <div className="st-ph">/{word.ph}/</div>}
        <button className="st-play" onClick={() => speak(word.w, rate)}><Play size={16} /> 播放标准发音</button>
        {exs.length > 0 && (
          <div className="st-example">
            <button className="example-play" onClick={() => speak(exs[0][0], rate)} title="朗读例句"><Volume2 size={15} /></button>
            <div>
              <div className="example-en">{exs[0][0]}</div>
              <div className="example-zh">{exs[0][1]}</div>
            </div>
          </div>
        )}
      </div>

      <div className="speak-record">
        {!audioUrl ? (
          <button
            className={`record-btn ${recording ? 'recording' : ''}`}
            onClick={recording ? stopRecording : startRecording}
          >
            {recording ? <><Square size={22} fill="currentColor" /> 停止录音</> : <><Mic size={24} /> 开始跟读录音</>}
          </button>
        ) : (
          <div className="record-actions">
            <button className="secondary-btn" onClick={() => { resetRecording(); startRecording() }}><RotateCcw size={16} /> 重录</button>
            <audio controls src={audioUrl} className="audio-player" />
          </div>
        )}
        {recording && <div className="recording-hint"><span className="pulse-dot" /> 正在录音，读完点停止…</div>}
        {analyzing && <div className="recording-hint">正在本地分析音频…</div>}
        {error && <div className="speak-error">{error}</div>}
      </div>

      {analysis && (
        <div className="analysis-card">
          <div className="analysis-head">
            <div className="analysis-score">
              <Activity size={18} />
              <strong>{analysis.score}</strong><span>流畅度参考分</span>
            </div>
            <div className={`feedback ${feedback.tone}`}>{feedback.text}</div>
          </div>

          <div className="waveform">
            {analysis.waveform.map((v, i) => (
              <div key={i} className="wf-bar" style={{ height: `${Math.max(4, v * 100)}%` }} />
            ))}
          </div>
          <div className="wave-label">你的录音波形</div>

          <div className="analysis-metrics">
            <div><span>有效发声</span><strong>{analysis.activeDuration}s</strong></div>
            <div><span>停顿次数</span><strong>{analysis.pauses}</strong></div>
            <div><span>发声占比</span><strong>{analysis.speechRatio}%</strong></div>
            <div><span>音节估计</span><strong>{analysis.syllables}</strong></div>
          </div>

          <div className="analysis-breakdown">
            {analysis.breakdown.map((b) => (
              <div className="bd-row" key={b.label}>
                <span>{b.label}</span>
                <div className="bd-track"><div style={{ width: `${b.value}%` }} /></div>
                <em>{b.value}</em>
              </div>
            ))}
          </div>

          <p className="analysis-note">这是基于时长、连贯度、停顿和响度稳定性的"流畅度参考分"，不代表音素级发音准确度。想更准，请对照标准发音多听多模仿。</p>
        </div>
      )}

      <button className="next-word-btn" onClick={finish} disabled={recording || analyzing}>
        {isLast ? '完成本轮' : '下一个词'} <ChevronRight size={16} />
      </button>

      <div className="privacy-banner speak-privacy">
        <ShieldCheck size={15} />
        <span>录音只在本机处理，绝不上传；流畅度分析完全离线，保护你的隐私。</span>
      </div>
    </div>
  )
}
