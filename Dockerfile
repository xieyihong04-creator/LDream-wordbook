FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=7860 \
    DATA_DIR=/tmp/wordbook \
    COOKIE_SECURE=1

WORKDIR /app

COPY requirements-web.txt ./
RUN pip install --no-cache-dir -r requirements-web.txt

COPY shici ./shici
COPY web_server.py ./

RUN useradd -m -u 1000 appuser \
    && mkdir -p /tmp/wordbook \
    && chown -R appuser:appuser /app /tmp/wordbook

USER appuser

EXPOSE 7860

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import urllib.request;urllib.request.urlopen('http://127.0.0.1:7860/healthz',timeout=4)"

CMD ["python", "web_server.py"]
