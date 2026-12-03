# AUCTUM Atlas Gateway — the single origin for every surface.
# No dependencies are installed: the image is the repository plus Node.
FROM node:24-alpine

ENV NODE_ENV=production \
    PORT=8080

WORKDIR /app

# Only what the gateway actually serves. Copying the whole repo keeps the
# design system, lexicon and docs available at /design and /packages.
COPY apps ./apps
COPY packages ./packages
COPY services ./services
COPY docs ./docs
COPY tools ./tools
COPY package.json ./

EXPOSE 8080

HEALTHCHECK --interval=20s --timeout=3s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "services/atlas-gateway/server.mjs"]
