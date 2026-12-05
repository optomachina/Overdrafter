FROM mcr.microsoft.com/playwright:v1.58.2-noble AS build

WORKDIR /app

COPY package.json package-lock.json tsconfig.json ./
# Keep the reviewed package inputs immutable even if npm recalculates peer metadata.
RUN sha256sum package.json package-lock.json > /tmp/worker-package-inputs.sha256 \
  && npm ci \
  && sha256sum -c /tmp/worker-package-inputs.sha256

COPY src ./src
RUN npm run build
RUN npm prune --omit=dev --no-save \
  && sha256sum -c /tmp/worker-package-inputs.sha256

FROM mcr.microsoft.com/playwright:v1.58.2-noble

WORKDIR /app

ENV NODE_ENV=production

ARG CAMOUFOX_URL=https://github.com/daijro/camoufox/releases/download/v152.0.4-beta.28/camoufox-152.0.4-beta.28-lin.x86_64.zip
ARG CAMOUFOX_SHA256=924f3109ccd6d47cd6a0384d67a345fadf975d48b6319f8dbbd5954c588982bd
ARG CAMOUFOX_UBO_URL=https://addons.mozilla.org/firefox/downloads/file/4940584/ublock_origin-1.73.0.xpi
ARG CAMOUFOX_UBO_SHA256=bccc51a773150af4af6e1fd62c7bfdeb7238b79ff2381b998fa9f2e38f64786a

# tesseract-ocr and the English data come from the noble archive at pinned
# distro versions so the OCR output of drawing pages is reproducible.
# libtesseract5 is pinned too, so a newer noble-updates library cannot leave
# tesseract-ocr with unmet dependencies. Language data is installed at build
# time; nothing is fetched at runtime.
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl poppler-utils unzip \
    libtesseract5=5.3.4-1build5 tesseract-ocr=5.3.4-1build5 tesseract-ocr-eng=1:4.1.0-2 tesseract-ocr-osd=1:4.1.0-2 \
  && command -v Xvfb \
  && tesseract --list-langs | grep -qx eng \
  && rm -rf /var/lib/apt/lists/*

COPY --from=build /app/package.json /app/package-lock.json ./
COPY --from=build /app/node_modules ./node_modules
COPY scripts/install-camoufox.mjs ./scripts/install-camoufox.mjs
# Camoufox resolves its cache from the runtime user's home directory, so the
# pinned assets live under pwuser's home. The files are root-owned and not
# writable by pwuser, so the worker cannot modify them in place. Their parent
# is pwuser's own cache directory, so file permissions do not stop the runtime
# user from replacing the tree as a whole; the launch preflight checks
# structure and versions only. The base image's /ms-playwright browser
# directory is world-writable as well. OVD-610 decides how to harden both.
#
# Deployed services and jobs pin WORKER_TEMP_DIR=/root/.cache/overdrafter-worker.
# Keep that path working for the non-root runtime: only the worker directory is
# owned by pwuser, and /root plus /root/.cache are traverse-only (no listing).
#
# scripts/ovd420-recovery-egress-control.sh runs this image with --user 0:0 and
# --cap-drop ALL, so uid 0 has no DAC override. /home/pwuser ships as 0750;
# make it traverse-only (0711) so that launcher can still reach the Camoufox
# assets through HOME=/home/pwuser without being able to list pwuser's home.
RUN ./node_modules/.bin/playwright install chromium \
  && ./node_modules/.bin/patchright install chromium \
  && mkdir -p /home/pwuser/.cache/camoufox/addons/UBO \
  && curl -fsSL "$CAMOUFOX_URL" -o /tmp/camoufox.zip \
  && echo "$CAMOUFOX_SHA256  /tmp/camoufox.zip" | sha256sum -c - \
  && unzip -q /tmp/camoufox.zip -d /home/pwuser/.cache/camoufox \
  && curl -fsSL "$CAMOUFOX_UBO_URL" -o /tmp/ubo.xpi \
  && echo "$CAMOUFOX_UBO_SHA256  /tmp/ubo.xpi" | sha256sum -c - \
  && unzip -q /tmp/ubo.xpi -d /home/pwuser/.cache/camoufox/addons/UBO \
  && printf '%s' '{"version":"152.0.4","release":"beta.28"}' > /home/pwuser/.cache/camoufox/version.json \
  && chown -R root:root /home/pwuser/.cache/camoufox \
  && chmod -R a+rX,go-w /home/pwuser/.cache/camoufox \
  && chown pwuser:pwuser /home/pwuser/.cache \
  && chmod 0711 /home/pwuser \
  && test -x /home/pwuser/.cache/camoufox/camoufox-bin \
  && rm -f /tmp/camoufox.zip /tmp/ubo.xpi \
  && mkdir -p /root/.cache/overdrafter-worker \
  && chown pwuser:pwuser /root/.cache/overdrafter-worker \
  && chmod 0700 /root/.cache/overdrafter-worker \
  && chmod 0711 /root /root/.cache
COPY --from=build /app/dist ./dist

# The STEP reader sandbox (OVD-1211) needs this image's Node to run the compiled child under the
# permission model. Fail the build if it cannot: a file that is not STEP must come back as not_step
# through the confined child, not as a start error or a reader failure.
RUN ["node", "--input-type=module", "-e", "console.log('STEP sandbox image Node', process.version); const { splitStepInSandbox } = await import('/app/dist/cad-import/step-sandbox.js'); const result = await splitStepInSandbox(new TextEncoder().encode('not a step file'), {}); if (result.status !== 'unsupported' || result.reason !== 'not_step') { console.error(process.version, JSON.stringify(result)); process.exit(1); } console.log('STEP sandbox ok');"]

# Fail the new image build if a browser archive or dependency ever adds a database.
RUN find /app /root/.cache /home/pwuser/.cache /ms-playwright -iname '*.mmdb' -print > /tmp/worker-mmdb-inventory \
  && test ! -s /tmp/worker-mmdb-inventory

# OVD-419 qualification requires an explicitly supplied, independently verified SHA.
ARG WORKER_BUILD_VERSION=unknown
ENV WORKER_BUILD_VERSION=${WORKER_BUILD_VERSION}
RUN ["node", "-e", "const version = process.env.WORKER_BUILD_VERSION ?? ''; if (version !== 'unknown' && (version.length !== 40 || /[^0-9a-f]/.test(version))) { console.error('WORKER_BUILD_VERSION must be unknown or a full lowercase Git SHA'); process.exit(1); }"]

# Run the worker and every browser it launches without root. Pin HOME so the
# Camoufox cache lookup (os.homedir()) finds the assets above even if the
# runtime does not derive HOME from /etc/passwd. Running as non-root is required
# before Chromium's sandbox can be enabled, but deploy-cloud-run.sh still sets
# PLAYWRIGHT_DISABLE_SANDBOX=true until a Cloud Run smoke proves the sandbox
# works there.
ENV HOME=/home/pwuser
USER pwuser

EXPOSE 8080

CMD ["node", "dist/index.js"]
