FROM mcr.microsoft.com/playwright/python:v1.45.0-jammy

WORKDIR /app

ENV PYTHONUNBUFFERED=1 \
    IS_CLOUD=true \
    PORT=7860 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
RUN playwright install chromium && chmod -R a+rX /ms-playwright

COPY . .

RUN useradd -m -u 1000 user || true \
    && chown -R 1000:1000 /app \
    && chmod -R u+rwX,g+rwX /app

USER 1000

EXPOSE 7860

CMD ["sh", "-c", "uvicorn server:app --host 0.0.0.0 --port ${PORT:-7860}"]
