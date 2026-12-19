# 测试公共配置：产物路径、Chromium 可执行文件、临时输出目录
import os
import shutil
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DIST = os.path.join(ROOT, 'dist', 'index.html')
URL = 'file://' + DIST
# 截图、导出备份等测试临时文件一律写到系统临时目录，不污染仓库
TMP = tempfile.mkdtemp(prefix='cihai-vocab-test-')

_candidates = [
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
    shutil.which('chromium'), shutil.which('chromium-browser'), shutil.which('google-chrome'),
]
CHROMIUM = next((p for p in _candidates if p and os.path.exists(p)), None)
