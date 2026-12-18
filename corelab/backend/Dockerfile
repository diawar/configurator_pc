FROM node:22-bookworm-slim AS post-cover
WORKDIR /opt/post-cover
RUN npm install --no-audit --no-fund --no-package-lock --no-save @napi-rs/canvas@0.1.80
COPY frontend/src/telegram-post-cover.ts backend/render-post-cover.mjs ./
RUN mv render-post-cover.mjs render.mjs

FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PYTHONPATH=/app
WORKDIR /app
COPY --from=post-cover /usr/local/bin/node /usr/local/bin/node
COPY --from=post-cover /opt/post-cover /opt/post-cover
COPY backend/requirements.txt .
RUN pip install --no-cache-dir --upgrade pip==26.3 \
    && pip install --no-cache-dir -r requirements.txt
COPY backend/app ./app
COPY backend/tests ./tests
COPY backend/alembic.ini .
COPY backend/alembic ./alembic
COPY mini-app ./mini-app
CMD ["sh", "-c", "alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port 8000"]
