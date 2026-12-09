FROM docker:29-cli@sha256:4e60c31615e83523afbb59773b25d055c0da9edcd5f80a4c6a6eebad49de1a25 AS docker-cli
FROM node:24-alpine3.23@sha256:3946fb783fdce8a2812136ea694bc95c698c4f4096f3fd18568dc27a8ac389dc
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose
WORKDIR /opt/dockvision
COPY package.json package-lock.json ./
COPY client/package.json ./client/package.json
COPY server/package.json ./server/package.json
RUN npm ci --workspace server --omit=dev && npm cache clean --force
COPY server/execution ./server/execution
COPY server/lib ./server/lib
COPY server/routes/RunLaunchRoutes.js server/routes/RunAccessRoutes.js ./server/routes/
COPY packaging/desktop/windows.yml ./WindowsVm/docker-compose.yml
ENV NODE_ENV=production DOCKVISION_VM_ROOT=/opt/dockvision/WindowsVm DOCKVISION_SHARED_ROOT=/data/shared DOCKVISION_VM_OS_ROOT=/data/os
CMD ["node", "server/execution/browserService.js"]