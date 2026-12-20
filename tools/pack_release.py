#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""词海 · 一键重打 NAS 部署包（仅用 Python 3 标准库）

用法：
  python3 tools/pack_release.py            # 重新生成 词海-NAS部署包.zip 并打印大小/哈希
  python3 tools/pack_release.py --check    # 只校验当前部署包文件列表与哈希，不重写

zip 为扁平结构（解压后 index.html 与脚本同目录），其中 feeds.planb.json 的
vocabDir 自动改为 "."（与 index.html 同层），避免手工改配置漏项。
"""
import argparse
import hashlib
import io
import json
import os
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ZIP_PATH = ROOT / '词海-NAS部署包.zip'

# (zip 内文件名, 仓库相对路径)
PLAIN_FILES = [
    ('index.html', 'dist/index.html'),
    ('部署说明.md', '部署说明.md'),
    ('桌面端与分层部署方案.md', '桌面端与分层部署方案.md'),
    ('fetch_feeds.py', 'tools/fetch_feeds.py'),
    ('vocab_hub.py', 'tools/vocab_hub.py'),
    ('vocab_auth.py', 'tools/vocab_auth.py'),
    ('vocab_mcp.py', 'tools/vocab_mcp.py'),
    ('vocab-hub.service.example', 'tools/vocab-hub.service.example'),
    ('nas-hub.example.json', 'tools/nas-hub.example.json'),
    ('feeds.example.opml', 'tools/feeds.example.opml'),
    ('feeds.example.json', 'tools/feeds.example.json'),
    ('feeds.commercial.example.json', 'tools/feeds.commercial.example.json'),
    ('feeds.personal.example.json', 'tools/feeds.personal.example.json'),
]


def planb_bytes():
    src = ROOT / 'tools' / 'feeds.planb.json'
    data = json.loads(src.read_text(encoding='utf-8'))
    data['vocabDir'] = '.'
    note = str(data.get('_说明') or '')
    old = '../dist 即词海 Web 目录，index.html 所在处；若把本配置放到 NAS Web 根目录与 index.html 同层，改成 "."'
    new = '部署包内本配置与 index.html 同目录，因此 vocabDir 为 "."；vocab_hub.py 启动时用 --dir 指定词海目录（同层可省略）'
    if old in note:
        note = note.replace(old, new)
    else:
        note += '；部署包内 vocabDir 为 "."（与 index.html 同层）'
    data['_说明'] = note
    return (json.dumps(data, ensure_ascii=False, indent=1) + '\n').encode('utf-8')


def collect():
    out = []
    for arc, rel in PLAIN_FILES:
        p = ROOT / rel
        if not p.is_file():
            raise FileNotFoundError(f'缺少文件：{rel}')
        out.append((arc, p.read_bytes()))
    out.append(('feeds.planb.json', planb_bytes()))
    return out


def fixed_info(name):
    zi = zipfile.ZipInfo(name, date_time=(2026, 1, 1, 0, 0, 0))
    zi.compress_type = zipfile.ZIP_DEFLATED
    zi.create_system = 3
    zi.external_attr = (0o100644 << 16)
    return zi


def build():
    files = collect()
    tmp = str(ZIP_PATH) + '.tmp'
    with zipfile.ZipFile(tmp, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for name, data in files:
            zf.writestr(fixed_info(name), data)
    os.replace(tmp, ZIP_PATH)
    with zipfile.ZipFile(ZIP_PATH) as zf:
        bad = zf.testzip()
        if bad:
            raise RuntimeError(f'部署包校验失败：{bad}')
        names = zf.namelist()
    sha = hashlib.sha256(ZIP_PATH.read_bytes()).hexdigest()
    print(f'[ok] 生成 {ZIP_PATH.name}：{ZIP_PATH.stat().st_size:,} 字节，{len(names)} 个文件')
    print(f'[ok] sha256：{sha}')
    for n in names:
        print(f'     - {n}')
    return 0


def check():
    if not ZIP_PATH.is_file():
        print('[error] 尚未生成部署包', file=sys.stderr)
        return 2
    files = collect()
    with zipfile.ZipFile(ZIP_PATH) as zf:
        bad = zf.testzip()
        names = zf.namelist()
        expected = [n for n, _ in files]
        if bad or names != expected:
            print(f'[error] 部署包文件列表或完整性不符：{names} != {expected}', file=sys.stderr)
            return 1
        for name, data in files:
            if zf.read(name) != data:
                print(f'[error] 部署包内 {name} 与仓库当前文件不一致，请重跑 pack_release.py', file=sys.stderr)
                return 1
    sha = hashlib.sha256(ZIP_PATH.read_bytes()).hexdigest()
    print(f'[ok] 部署包为最新：{ZIP_PATH.stat().st_size:,} 字节，{len(names)} 个文件，sha256 {sha}')
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description='重打词海 NAS 部署包（扁平结构 + 自动调整 feeds.planb.json）')
    ap.add_argument('--check', action='store_true', help='只检查部署包是否与仓库文件一致，不重写')
    args = ap.parse_args(argv)
    try:
        return check() if args.check else build()
    except Exception as e:
        print(f'[error] {e}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
