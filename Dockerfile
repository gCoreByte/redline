FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && git config --system --add safe.directory '*'

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY bin ./bin
COPY lib ./lib
COPY public ./public
COPY prompts ./prompts
RUN ln -s /app/bin/redline /usr/local/bin/redline

ENV NODE_ENV=production \
    REDLINE_HOST=0.0.0.0 \
    REDLINE_PORT=4711 \
    REDLINE_RUNNER=off \
    REDLINE_DOCKER=1

USER node
EXPOSE 4711
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "require('http').get({host:'127.0.0.1',port:process.env.REDLINE_PORT,path:'/style.css'},(r)=>process.exit(r.statusCode===200?0:1)).on('error',()=>process.exit(1))"
CMD ["redline", "hub", "--no-open"]
