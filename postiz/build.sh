#!/bin/bash
# Rebuilds the Postiz frontend with the patches of ./patches, inside the
# pinned image. Tuned for a laptop: webpack instead of Turbopack, whose memory
# use (over 4 GB here) cannot be bounded; no source map, no type check, no
# Sentry build plugin (no Sentry server is configured).
set -euo pipefail
cd /app
for patch in /tmp/patches/*.patch; do
  echo "applying $(basename "$patch")"
  patch -s -p1 --fuzz=0 < "$patch"
done
cd apps/frontend
cp next.config.js /tmp/next.config.js
# Build-time settings only: the shipped config is put back at the end.
# isomorphic-dompurify stays external: it brings its own jsdom, which cannot be bundled.
sed -i \
  -e "s/productionBrowserSourceMaps: true,/productionBrowserSourceMaps: false, typescript: { ignoreBuildErrors: true }, serverExternalPackages: ['isomorphic-dompurify'],/" \
  -e "s/proxyTimeout: 90_000,/proxyTimeout: 90_000, webpackMemoryOptimizations: true, webpackBuildWorker: true, cpus: 2,/" \
  -e "s/config.devtool = isServer.*/config.devtool = false;/" \
  -e "s/^export default withSentryConfig(nextConfig, {/export default nextConfig; void ({/" \
  next.config.js
for setting in ignoreBuildErrors isomorphic-dompurify webpackBuildWorker 'devtool = false' 'default nextConfig'; do grep -q "$setting" next.config.js; done
rm -rf .next
export NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS="--max-old-space-size=${HEAP_MB:-2300}"
/app/node_modules/.bin/next build --webpack
cp /tmp/next.config.js next.config.js
rm -rf .next/cache .next/trace* .next/diagnostics
