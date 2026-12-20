FROM python:3.12-slim-bookworm

RUN apt-get update \
  && apt-get install -y --no-install-recommends libgomp1 \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
# rapidocr pulls the GUI opencv-python (needs X libraries); keep only headless.
RUN pip install --no-cache-dir -r requirements.txt \
  && pip uninstall -y opencv-python \
  && pip install --no-cache-dir --no-deps --force-reinstall opencv-python-headless==4.11.0.86 \
  && python -c "import cv2, rapidocr_onnxruntime"
COPY ocr_backend ./ocr_backend
COPY tests ./tests
ENV PYTHONUNBUFFERED=1
ENV PYTHONPATH=/app
ENV OCR_BACKEND_HOST=0.0.0.0
ENV OCR_BACKEND_PORT=8091
EXPOSE 8091
HEALTHCHECK --interval=5s --timeout=3s --start-period=20s --retries=12 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8091/health')"
CMD ["python", "-m", "ocr_backend"]
