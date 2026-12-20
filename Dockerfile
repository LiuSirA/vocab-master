# 词海 Vocab Master —— 单容器部署（Hub 同时提供静态页与 API）
# 构建：docker build -t cihai-vocab:local .
# 运行：docker run -d -p 8787:8787 -v cihai-data:/data cihai-vocab:local
FROM python:3.11-slim

WORKDIR /app

# 仅用 Python 标准库，无需 pip 依赖
COPY tools/vocab_hub.py tools/vocab_auth.py tools/fetch_feeds.py /app/
COPY tools/feeds.planb.json /app/feeds.planb.json
COPY dist/index.html /app/index.html

# 账户与学习数据、令牌放在 /data（挂卷持久化）
ENV VOCAB_HUB_DATA_DIR=/data \
    VOCAB_HUB_TOKEN_FILE=/data/hub_token \
    VOCAB_HUB_ASR_URL="" \
    VOCAB_HUB_ASSESS_URL=""

EXPOSE 8787

CMD ["python3", "vocab_hub.py", \
     "--host", "0.0.0.0", "--port", "8787", \
     "--dir", "/app", "--data-dir", "/data"]
