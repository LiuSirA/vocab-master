import React, { useState, useRef, useEffect } from 'react'
import { Mic, Square, Play, RotateCcw, Volume2, Activity, ChevronRight, ShieldCheck } from 'lucide-react'
import { getExamples } from '../lib/data.js'
import { speak } from '../lib/speech.js'
import { analyzeSpeech, scoreFeedback } from '../lib/audio.js'
import { probeAssess, assessPronunciation, normalizeAssessmentResult } from '../lib/pronunciation.js'

// 口语跟读练习卡片（嵌入学习页的「口语跟读」模式）
// 录音只在本机处理，分析完全离线；卸载/切词时停止录音并释放麦克风
export default function SpeakPractice({ word, rate = 0.85, onNext, isLast = false }) {
  const [recording, setRecording] = useState(false)
  const [audioUrl, setAudioUrl] = useState(null)
  const [analysis, setAnalysis] = useState(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [error, setError] = useState('')
  // 档位3可选音素级评测：探测到才启用，未配置/失败一律静默降级到纯本地流畅度分
  const [assessAvailable, setAssessAvailable] = useState(false)
  const [pronunciation, setPronunciation] = useState(null)
  const [assessing, setAssessing] = useState(false)
  const assessAvailableRef = useRef(false)

  const recorderRef = useRef(null)
  const streamRef = useRef(null)
  const chunksRef = useRef([])
  const audioUrlRef = useRef(null)
  const aliveRef = useRef(true)
  const wordRef = useRef(word?.w || '')
  wordRef.current = word?.w || ''

  useEffect(() => {
    aliveRef.current = true
    // 探测可选音素级评测服务（默认关闭，探测失败不报错）
    probeAssess().then((ok) => {
      if (aliveRef.current) { setAssessAvailable(ok); assessAvailableRef.current = ok }
    }).catch(() => {})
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
    setPronunciation(null)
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
        // 本地流畅度分：始终运行，是默认基础
        setAnalyzing(true)
        try {
          const res = await analyzeSpeech(blob, wordRef.current)
          if (aliveRef.current) setAnalysis(res)
        } catch (err) {
          if (aliveRef.current) setError('分析失败：' + (err.message || '未知错误'))
        } finally {
          if (aliveRef.current) setAnalyzing(false)
        }
        // 可选音素级评测：探测到服务才发起，失败静默降级（不影响上面的流畅度分）
        if (assessAvailableRef.current) {
          setAssessing(true)
          try {
            const raw = await assessPronunciation(blob, wordRef.current)
            const normalized = normalizeAssessmentResult(raw)
            if (aliveRef.current) setPronunciation(normalized)
          } catch { /* 静默降级：评测失败时只用本地流畅度分 */ }
          finally {
            if (aliveRef.current) setAssessing(false)
          }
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
        {assessing && <div className="recording-hint">正在评测发音准确度…</div>}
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

      {/* 可选音素级评测：仅当 Hub 配置了评测服务且结果可用时显示 */}
      {pronunciation && (
        <div className="pron-card">
          <div className="pron-head">
            <span className="pron-title">音素级评测</span>
            {pronunciation.reliable ? (
              pronunciation.score != null && <span className="pron-score">{pronunciation.score}<em>分</em></span>
            ) : (
              <span className="pron-unreliable">录音可能不匹配/过短，仅供参考</span>
            )}
          </div>
          {pronunciation.reliable && (
            <div className="pron-dims">
              <div><span>准确度</span><strong>{pronunciation.accuracy ?? '—'}</strong></div>
              <div><span>流利度</span><strong>{pronunciation.fluency ?? '—'}</strong></div>
              <div><span>韵律</span><strong>{pronunciation.prosodic ?? '—'}</strong></div>
            </div>
          )}
          {!pronunciation.reliable && pronunciation.reasons?.length > 0 && (
            <p className="pron-reason">{pronunciation.reasons[0]}</p>
          )}
          {/* 错词信息本身是识别结果，即使分数不可靠也应当展示 */}
          {pronunciation.wordsWithErrors.length > 0 && (
            <div className="pron-errors">
              <div className="pron-errors-label">需改进的音素：</div>
              {pronunciation.wordsWithErrors.slice(0, 5).map((e, i) => (
                <div className="pron-error-row" key={i}>
                  <span className="pron-word">{e.word || word.w}</span>
                  <span className="pron-ph">标准 /{e.expected}/</span>
                  {e.heard && <span className="pron-ph pron-heard">实际 /{e.heard}/</span>}
                </div>
              ))}
              {pronunciation.wordsWithErrors.some((e) => e.phones?.length > 0) && (
                <div className="pron-phoneme-hints">
                  {pronunciation.wordsWithErrors.slice(0, 5).filter((e) => e.phones?.length > 0).map((e, i) => (
                    <span className="pron-hint" key={'h' + i}>
                      <strong>{e.word || word.w}</strong>
                      {e.phones.map((p, j) => (
                        <em key={j}>/{p.expected}/ → /{p.heard}/</em>
                      ))}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}
          {pronunciation.feedback && <p className="pron-feedback">{pronunciation.feedback}</p>}
          <p className="pron-note">音素级评分由局域网评测服务在后台计算，音频不出局域网。</p>
        </div>
      )}

      <button className="next-word-btn" onClick={finish} disabled={recording || analyzing}>
        {isLast ? '完成本轮' : '下一个词'} <ChevronRight size={16} />
      </button>

      <div className="privacy-banner speak-privacy">
        <ShieldCheck size={15} />
        <span>流畅度分析完全在本机离线计算；仅当管理员启用音素级评测时，录音才会经你的局域网服务处理，绝不上传公网。</span>
      </div>
    </div>
  )
}
