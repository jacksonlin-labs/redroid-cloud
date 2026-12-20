FROM python:3.12-slim-bookworm

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY vision_worker ./vision_worker
COPY tests ./tests
ENV PYTHONUNBUFFERED=1
ENV PYTHONPATH=/app
ENV VISION_WORKER_HOST=0.0.0.0
ENV VISION_WORKER_PORT=8090
EXPOSE 8090
HEALTHCHECK --interval=5s --timeout=3s --start-period=5s --retries=12 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8090/health')"
CMD ["python", "-m", "vision_worker"]
