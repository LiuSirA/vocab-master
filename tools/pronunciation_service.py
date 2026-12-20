#!/usr/bin/env python3
"""词海 —— 可选音素级发音评测服务（档位3）。

基于 OpenPronounce（AGPL-3.0，与词海许可兼容）提供 /assess 接口，
由 vocab_hub.py 的 /api/assess 反向代理调用，仅用于局域网，不对外暴露。

设计要点：
1. 离线优先：默认 acoustic=False + transcription=False + prosody=False，
   不触发 gTTS 联网生成参考音频，只加载音素识别器 + 英语训练评分器。
   这样下载量减半、无外网依赖，i7-6700HQ 这类老机器也能跑（约 1-3 秒/次）。
2. 结果归一化：只回传前端稳定消费的精简字段，屏蔽模型底层大字典。
3. 无状态：音频写临时文件随用随删；模型由 OpenPronounce 懒加载并缓存。

启动：
  python3 pronunciation_service.py --port 8791
或
  uvicorn pronunciation_service:app --host 127.0.0.1 --port 8791

依赖（在 Docker 镜像内安装，沙箱不安装）：
  pip install 'openpronounce[app]'   # 含 fastapi/uvicorn
  apt install ffmpeg espeak-ng       # 解码 webm / G2P

环境变量：
  OPENPRONOUNCE_LANG             默认语言（默认 en）
  OPENPRONOUNCE_ACOUSTIC         是否启用声学 DTW（需 gTTS 联网，默认 0）
  OPENPRONOUNCE_TRANSCRIPTION    是否启用词转录（加载第二个模型，默认 0）
  OPENPRONOUNCE_PROSODY          是否回传韵律曲线（默认 0）
  OPENPRONOUNCE_ALLOWED_ORIGINS  CORS 来源，逗号分隔（默认 *）
"""

import argparse
import base64
import logging
import os
import tempfile

from fastapi import Body, FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

SERVICE = 'vocab-pronunciation'
VERSION = '1.0.0'
MAX_BODY = 8 * 1024 * 1024  # 与 Hub /api/assess 上限一致

logging.basicConfig(level=logging.INFO, format='[assess] %(levelname)s %(message)s')
log = logging.getLogger(SERVICE)


def _env_bool(name, default=False):
    raw = os.environ.get(name)
    if raw is None:
        return default
    return str(raw).strip().lower() in ('1', 'true', 'yes', 'on')


# 运行配置：默认离线最轻量，只做音素级 GOP + 训练评分
DEFAULT_LANG = os.environ.get('OPENPRONOUNCE_LANG', 'en').strip() or 'en'
ACOUSTIC = _env_bool('OPENPRONOUNCE_ACOUSTIC', False)
TRANSCRIPTION = _env_bool('OPENPRONOUNCE_TRANSCRIPTION', False)
PROSODY = _env_bool('OPENPRONOUNCE_PROSODY', False)
ALLOWED_ORIGINS = [o.strip() for o in os.environ.get('OPENPRONOUNCE_ALLOWED_ORIGINS', '*').split(',') if o.strip()] or ['*']

_engine = None


def get_engine():
    """懒加载 OpenPronounce，避免服务启动就下载模型；返回 (assess, load_audio)。"""
    global _engine
    if _engine is None:
        try:
            from openpronounce import assess, load_audio
        except ImportError as e:
            raise RuntimeError('OpenPronounce 未安装，请先 pip install openpronounce[app]') from e
        _engine = (assess, load_audio)
    return _engine


# ---------- 结果归一化（纯函数，可独立单测，不依赖模型） ----------

def _clamp_score(value):
    """把任意值收敛为 0-100 整数；无效（None/NaN/越界）返回 None。"""
    try:
        f = float(value)
    except (TypeError, ValueError):
        return None
    if f != f or f < 0 or f > 100:  # NaN 判断 f != f
        return None
    return round(f)


def _clamp01(value):
    try:
        f = float(value)
    except (TypeError, ValueError):
        return None
    if f != f or f < 0 or f > 1:
        return None
    return round(f, 3)


def _join_phones(seq):
    """音素数组 → 可读字符串（真实引擎返回 ['h','ə','l','oʊ']）。"""
    if isinstance(seq, (list, tuple)):
        return ' '.join(str(p) for p in seq if str(p))
    return str(seq or '')


def _normalize_errors(differences):
    """从真实引擎结构中提取"读错的词"。

    OpenPronounce 1.1.0 的 errors 信息不在 differences.errors 里，而在
    differences.words[]：逐词对齐结果，每项含
        {position, word, expected:[音素], actual:[音素], confidence,
         mispronounced:bool, phones:[{expected, heard, confidence, ...}]}
    differences.errors / words_with_errors 在本版本中为空列表。

    这里按 mispronounced 标记挑出错词，并给出该词的标准音素串、实际音素串，
    以及逐音素的错读明细（expected != heard）。若 words 不可用，
    再回退到 differences.errors 兼容其他版本。
    """
    out = []
    words = differences.get('words') if isinstance(differences, dict) else None
    if isinstance(words, list):
        for w in words:
            if not isinstance(w, dict):
                continue
            wrong = w.get('mispronounced')
            phones = w.get('phones') if isinstance(w.get('phones'), list) else []
            bad_phones = []
            for p in phones:
                if not isinstance(p, dict):
                    continue
                exp = str(p.get('expected') or '')
                heard = str(p.get('heard') or '')
                if not exp or not heard or exp == heard:
                    continue
                bad_phones.append({
                    'expected': exp,
                    'heard': heard,
                    'confidence': _clamp01(p.get('confidence')),
                })
            # 没给 mispronounced 标记时，用"有错音素"兜底
            if wrong is None:
                wrong = bool(bad_phones)
            if not wrong:
                continue
            out.append({
                'word': str(w.get('word') or ''),
                'expected': _join_phones(w.get('expected')),
                'heard': _join_phones(w.get('actual')),
                'position': w.get('position'),
                'confidence': _clamp01(w.get('confidence')),
                'phones': bad_phones,
            })
        return out

    # 回退：其它版本或自定义引擎的 differences.errors
    for e in (differences.get('errors') or []) if isinstance(differences, dict) else []:
        if not isinstance(e, dict):
            continue
        out.append({
            'word': str(e.get('word') or ''),
            'expected': _join_phones(e.get('expected')),
            'heard': _join_phones(e.get('actual') or e.get('heard')),
            'position': e.get('position'),
            'confidence': _clamp01(e.get('confidence')),
            'phones': [],
        })
    return out


# 引擎原始原因（英文）→ 中文提示。未知原因原样保留，便于排查。
REASON_ZH = {
    'the recording does not match the sentence': '录音与目标单词/句子不匹配，可能读成了别的词',
    'the recording is too short': '录音太短，可能没读完整',
    'the recording is too quiet': '录音音量太低',
    'the recording is clipped': '录音有削波失真，音量过大',
    'the recording is too noisy': '录音环境噪声过大',
}


def _normalize_reasons(reasons):
    """引擎原因列表 → 中文可读提示。"""
    out = []
    for r in reasons or []:
        if not isinstance(r, str):
            continue
        text = r.strip()
        if not text:
            continue
        out.append(REASON_ZH.get(text.lower(), text))
    return out[:8]


def normalize_assessment(raw):
    """把 OpenPronounce 原始结果归一化为前端稳定的精简结构。纯函数，可单测。

    返回 None 表示原始结果无效。reliable=False 时前端应提示"录音可能不匹配/太短"，
    而不是直接把分数当真。
    """
    if not isinstance(raw, dict):
        return None
    scores = raw.get('scores') if isinstance(raw.get('scores'), dict) else {}
    total = _clamp_score(scores.get('total'))
    if total is None:
        total = _clamp_score(raw.get('score'))
    if total is None:
        total = _clamp_score(raw.get('formula_score'))

    differences = raw.get('differences') if isinstance(raw.get('differences'), dict) else {}
    reasons = raw.get('reasons') or []
    if not isinstance(reasons, list):
        reasons = []

    return {
        'ok': True,
        'score': total,
        'accuracy': _clamp_score(scores.get('accuracy')),
        'fluency': _clamp_score(scores.get('fluency')),
        'prosodic': _clamp_score(scores.get('prosodic')),
        'reliable': bool(raw.get('reliable', True)),
        'reasons': _normalize_reasons(reasons),
        'phonemeErrorRate': _clamp01(differences.get('phoneme_error_rate')),
        'wordErrorRate': _clamp01(differences.get('word_error_rate')),
        'wordsWithErrors': _normalize_errors(differences),
        'transcript': str(raw.get('transcribe') or '').strip() or None,
        'feedback': str(raw.get('feedback') or '').strip() or None,
        'language': str(raw.get('language') or DEFAULT_LANG),
    }


def _mime_suffix(mime):
    """按 mime 给临时文件挑后缀；webm/opus 交给 OpenPronounce 内部 ffmpeg 解码。"""
    m = (mime or '').lower()
    if 'wav' in m:
        return '.wav'
    if 'mp3' in m:
        return '.mp3'
    if 'ogg' in m:
        return '.ogg'
    if 'm4a' in m or 'mp4' in m:
        return '.m4a'
    return '.webm'


# ---------- HTTP 服务 ----------

app = FastAPI(title=SERVICE, version=VERSION)
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=['GET', 'POST', 'OPTIONS'],
    allow_headers=['Content-Type', 'Authorization'],
)


@app.get('/health')
def health():
    return {
        'ok': True, 'service': SERVICE, 'version': VERSION,
        'engine': 'openpronounce',
        'config': {
            'language': DEFAULT_LANG,
            'acoustic': ACOUSTIC,
            'transcription': TRANSCRIPTION,
            'prosody': PROSODY,
        },
    }


@app.post('/assess')
def assess_endpoint(body: dict = Body(...)):
    """评测一次跟读录音。body: {audio: base64, text: 目标文本, lang?, mime?}。"""
    audio_b64 = str(body.get('audio') or '')
    text = str(body.get('text') or '').strip()
    lang = str(body.get('lang') or DEFAULT_LANG).strip() or DEFAULT_LANG
    if not audio_b64:
        raise HTTPException(400, '缺少音频内容')
    if not text:
        raise HTTPException(400, '缺少参考文本')
    try:
        audio_bytes = base64.b64decode(audio_b64, validate=True)
    except Exception:
        raise HTTPException(400, '音频不是合法 base64')
    if not audio_bytes or len(audio_bytes) > MAX_BODY:
        raise HTTPException(413, '音频过大')

    assess, load_audio = get_engine()
    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile(suffix=_mime_suffix(body.get('mime')), delete=False) as f:
            f.write(audio_bytes)
            tmp_path = f.name
        waveform = load_audio(tmp_path)
        raw = assess(
            waveform, text=text, lang=lang,
            acoustic=ACOUSTIC, transcription=TRANSCRIPTION, prosody=PROSODY,
        )
    except RuntimeError as e:
        log.exception('assess failed')
        raise HTTPException(502, str(e)[:200])
    except Exception as e:
        log.exception('assess internal error')
        raise HTTPException(500, '评测服务内部错误')
    finally:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass

    result = normalize_assessment(raw)
    if result is None:
        raise HTTPException(500, '评测结果无效')
    return result


def main():
    parser = argparse.ArgumentParser(description='词海可选音素级发音评测服务')
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=8791)
    args = parser.parse_args()
    import uvicorn
    uvicorn.run(app, host=args.host, port=args.port, log_level='info')


if __name__ == '__main__':
    main()
