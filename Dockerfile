FROM node:22-slim AS nodebin

FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=8080

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=nodebin /usr/local/bin/node /usr/local/bin/node

RUN useradd --create-home --shell /bin/bash kibangou

WORKDIR /app

COPY --chown=kibangou:kibangou . /app

RUN mkdir -p /app/data && chown -R kibangou:kibangou /app/data

USER kibangou

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python3 -c "import os, urllib.request; urllib.request.urlopen('http://127.0.0.1:' + os.environ.get('PORT', '8080') + '/manifest.webmanifest', timeout=3)" || exit 1

CMD ["python3", "server.py"]
