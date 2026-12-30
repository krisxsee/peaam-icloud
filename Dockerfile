FROM oven/bun:1.5.0@sha256:01967713f1169462f5d7a800801b3371a1061262bb44b9425a9049cee5d8eed8
WORKDIR /app
# Arimo, the server's only font, as wide as Helvetica, writes the text in drawing pictures.
ADD --chmod=644 https://raw.githubusercontent.com/googlefonts/Arimo/22e482e2ce0ebb2e6f88ba49d029d60f558d5d67/fonts/ttf/Arimo-Regular.ttf /usr/share/fonts/
RUN mkdir -p /etc/fonts && echo '<fontconfig><dir>/usr/share/fonts</dir><cachedir>/tmp/fontconfig</cachedir></fontconfig>' > /etc/fonts/fonts.conf
COPY package.json bun.lock ./
# Development and the server run the same Bun, or the build stops.
RUN test "$(bun -p 'require("./package.json").devDependencies.bun')" = "$(bun --version)"
RUN bun install --frozen-lockfile --production
COPY src ./src
COPY tsconfig.json ./
# The GitHub deploy passes the commit it builds, so each page links to the code that runs.
ARG COMMIT_URL=""
ENV COMMIT_URL=$COMMIT_URL NODE_ENV=production PORT=3000 DATA_DIR=/data
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s CMD bun -e "fetch('http://localhost:3000/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["bun", "src/server.ts"]
