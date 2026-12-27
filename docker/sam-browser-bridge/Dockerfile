FROM mcr.microsoft.com/playwright:v1.59.1-noble

ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    NODE_OPTIONS="--dns-result-order=ipv4first"

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund

COPY ssrf.mjs extract.mjs request.mjs browse.mjs server.mjs ./
RUN chown -R pwuser:pwuser /app

USER pwuser
EXPOSE 4310
CMD ["node", "server.mjs"]
