#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""词海 · MCP 适配器（可选外壳：把 vocab_hub 的 HTTP API 包装成 MCP 工具，stdio 模式）

定位：底座是 NAS 上的 HTTP API（tools/vocab_hub.py，零依赖）；本文件只负责把 API
包装成 WorkBuddy 客户端可调用的 MCP 工具，供对话中直接查词海/触发抓取。
WorkBuddy 定时任务不需要它——定时任务直接用 HTTP 调 API 更稳（不依赖客户端 MCP 状态）。

依赖：pip install "mcp>=1.0"（若只跑 HTTP API 与定时任务，无需安装）。

环境变量：
  VOCAB_HUB_URL        词海本地服务地址（默认 http://127.0.0.1:8787）
  VOCAB_HUB_TOKEN      访问令牌（未设时读 VOCAB_HUB_TOKEN_FILE）
  VOCAB_HUB_TOKEN_FILE 令牌文件（默认 ~/.vocab_hub_token）
  VOCAB_HUB_TIMEOUT    普通请求超时秒数（默认 15；refresh 固定放宽到 240）

WorkBuddy 客户端配置示例（~/.workbuddy/mcp.json 或 ~/.codebuddy/mcp.json，令牌只写在本机用户配置里）：
  {
    "mcpServers": {
      "vocab-hub": {
        "command": "python3",
        "args": ["/你的路径/tools/vocab_mcp.py"],
        "env": {
          "VOCAB_HUB_URL": "http://192.168.1.10:8787",
          "VOCAB_HUB_TOKEN": "你的令牌"
        }
      }
    }
  }

用法：
  python3 vocab_mcp.py            # 作为 stdio MCP 服务器运行（由 WorkBuddy 启动）
  python3 vocab_mcp.py --selftest # 用当前环境变量检查能否连上词海本地服务
"""
import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

try:
    from mcp.server.mcpserver import MCPServer  # mcp >= 2.0
except ImportError:  # pragma: no cover - 兼容 mcp 1.x
    try:
        from mcp.server.fastmcp import FastMCP as MCPServer  # type: ignore
    except ImportError:
        print('缺少 mcp 依赖：请先执行 pip install "mcp>=1.0"（只跑 HTTP API 时不需要本文件）',
              file=sys.stderr)
        raise

HUB_URL = os.environ.get('VOCAB_HUB_URL', 'http://127.0.0.1:8787').rstrip('/')
DEFAULT_TIMEOUT = float(os.environ.get('VOCAB_HUB_TIMEOUT', '15'))
SECTIONS = ('news', 'science')


def _token():
    tok = (os.environ.get('VOCAB_HUB_TOKEN') or '').strip()
    if tok:
        return tok
    path = os.path.expanduser(os.environ.get('VOCAB_HUB_TOKEN_FILE', '~/.vocab_hub_token'))
    try:
        with open(path, 'r', encoding='utf-8') as f:
            return f.read().strip()
    except OSError:
        return ''


def _call(method, path, body=None, timeout=None):
    token = _token()
    if not token:
        return {'ok': False, 'error': 'missing_token',
                'message': '未配置 VOCAB_HUB_TOKEN，也读不到 ~/.vocab_hub_token'}
    data = json.dumps(body, ensure_ascii=False).encode('utf-8') if body is not None else None
    req = urllib.request.Request(HUB_URL + path, data=data, method=method)
    req.add_header('Authorization', 'Bearer ' + token)
    req.add_header('Accept', 'application/json')
    if data is not None:
        req.add_header('Content-Type', 'application/json')
    try:
        with urllib.request.urlopen(req, timeout=timeout or DEFAULT_TIMEOUT) as resp:
            raw = resp.read().decode('utf-8', errors='replace')
            return json.loads(raw)
    except urllib.error.HTTPError as e:
        try:
            raw = e.read().decode('utf-8', errors='replace')
            data = json.loads(raw)
            if isinstance(data, dict):
                data.setdefault('status', e.code)
                return data
        except Exception:
            pass
        return {'ok': False, 'error': 'http_error', 'status': e.code}
    except Exception as e:
        return {'ok': False, 'error': 'hub_unreachable',
                'message': f'无法连接词海本地服务 {HUB_URL}：{e}'}


server = MCPServer(
    name='vocab-hub',
    instructions='词海背单词应用的 NAS 本地服务：查询板块统计、最近新增文章，或触发 RSS 抓取写入词海。'
                 '只返回服务端真实数据，不编造新闻；内容仅供个人学习。',
)


@server.tool()
def vocab_status() -> str:
    """查看词海 NAS 本地服务状态：英语新闻/科技科普文章数量、来源、更新时间，以及最近一次抓取新增数。"""
    return json.dumps(_call('GET', '/api/v1/status'), ensure_ascii=False)


@server.tool()
def vocab_latest() -> str:
    """读取词海最近一次抓取写入的新增文章列表（标题、来源、发布时间、摘要、原文链接、许可）。"""
    return json.dumps(_call('GET', '/api/v1/latest'), ensure_ascii=False)


@server.tool()
def vocab_articles(section: str = 'news', limit: int = 10) -> str:
    """列出词海某个板块最近的文章元数据（不含正文）。section 取 news（英语新闻）或 science（科技科普），limit 取 1~30。"""
    sec = section if section in SECTIONS else 'news'
    try:
        n = max(1, min(30, int(limit)))
    except (TypeError, ValueError):
        n = 10
    q = urllib.parse.urlencode({'section': sec, 'limit': n})
    return json.dumps(_call('GET', '/api/v1/articles?' + q), ensure_ascii=False)


@server.tool()
def vocab_refresh(timeout: int = 12) -> str:
    """让 NAS 立即抓取全部 RSS 订阅源并合并写入词海（news.json / science.json），返回本次新增条目与失败源；耗时约 10~100 秒。"""
    try:
        t = max(5, min(30, int(timeout)))
    except (TypeError, ValueError):
        t = 12
    return json.dumps(_call('POST', '/api/v1/refresh', {'timeout': t},
                            timeout=max(DEFAULT_TIMEOUT, 240)), ensure_ascii=False)


def selftest():
    """命令行自检：不启动 MCP，直接验证到词海本地服务的连通性与令牌。"""
    token = _token()
    print(f'HUB_URL = {HUB_URL}')
    print(f'token   = {"已配置（长度 %d）" % len(token) if token else "未配置"}')
    try:
        with urllib.request.urlopen(HUB_URL + '/health', timeout=DEFAULT_TIMEOUT) as resp:
            print('health  =', resp.read().decode('utf-8', errors='replace'))
    except Exception as e:
        print(f'health  = 失败：{e}')
        return 1
    st = _call('GET', '/api/v1/status')
    print('status  =', json.dumps(st, ensure_ascii=False)[:600])
    return 0 if st.get('ok') else 1


def main(argv=None):
    ap = argparse.ArgumentParser(description='词海 MCP 适配器（stdio，把 vocab_hub HTTP API 包装为 MCP 工具）')
    ap.add_argument('--selftest', action='store_true', help='检查到词海本地服务的连通性与令牌后退出')
    args = ap.parse_args(argv)
    if args.selftest:
        return selftest()
    server.run(transport='stdio')
    return 0


if __name__ == '__main__':
    sys.exit(main())
