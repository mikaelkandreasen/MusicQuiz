# MusicQuiz. Ingen eksterne npm-pakker, så der er intet at installere.
FROM node:24-alpine
LABEL org.opencontainers.image.licenses="MIT AND LicenseRef-SAEM-Design" org.opencontainers.image.source="https://github.com/" org.opencontainers.image.title="MusicQuiz"
ENV NODE_ENV=production PORT=8080 DATA_DIR=/data
WORKDIR /app
COPY --chown=node:node package.json LICENSE LICENSE-DESIGN.md CHANGELOG.md ./
COPY --chown=node:node server ./server
COPY --chown=node:node public ./public
COPY --chown=node:node packs ./packs
COPY --chown=node:node packs-demo ./packs-demo
COPY --chown=node:node docs ./docs
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
