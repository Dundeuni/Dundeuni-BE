FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package*.json ./
COPY prisma ./prisma
RUN npm ci
COPY . .
RUN node -e 'const fs=require("fs");const p=JSON.parse(fs.readFileSync("tsconfig.build.json","utf8"));p.include=["src/**/*.ts"];p.compilerOptions={...p.compilerOptions,rootDir:"./src"};fs.writeFileSync("tsconfig.build.json",JSON.stringify(p))'
RUN npm run build
RUN test -f dist/main.js
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000
EXPOSE 3000
CMD ["node", "dist/main.js"]
