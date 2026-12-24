FROM node:24-bookworm-slim
WORKDIR /collector
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && \
    ./node_modules/.bin/playwright install --with-deps chrome && \
    apt-get update && apt-get install -y --no-install-recommends xauth xvfb && \
    rm -rf /var/lib/apt/lists/* && mkdir data && chown node:node data
COPY ingestion/ ingestion/
COPY database/payload.ts database/
COPY ops/reference.json ops/
USER node
ENV TZ=America/New_York
ENTRYPOINT ["xvfb-run","-a","node","ingestion/diagnose.ts"]
