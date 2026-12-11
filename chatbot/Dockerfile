# 多阶段构建：编译 brainMemory + chatbot，运行阶段只留产物
FROM node:24-alpine AS builder

WORKDIR /build

# 1. 先构建本地依赖 brainMemory
COPY brainMemory/package.json brainMemory/tsconfig.json ./brainMemory/
COPY brainMemory/src ./brainMemory/src
RUN cd brainMemory && npm install --no-audit --no-fund && npm run build

# 2. 再构建 chatbot（lunr-memory 用 file:../brainMemory 相对路径）
COPY chatbot/package.json chatbot/tsconfig.json ./chatbot/
COPY chatbot/src ./chatbot/src
RUN cd chatbot && npm install --no-audit --no-fund && npm run build

# 3. 运行阶段
FROM node:24-alpine
WORKDIR /app

COPY --from=builder /build/brainMemory ./brainMemory
COPY --from=builder /build/chatbot/node_modules ./chatbot/node_modules
COPY --from=builder /build/chatbot/dist ./chatbot/dist
COPY chatbot/public ./chatbot/public
COPY chatbot/package.json ./chatbot/package.json

WORKDIR /app/chatbot
RUN mkdir -p data

ENV NODE_ENV=production
EXPOSE 3080

# 健康检查：容器编排可用 /api/health
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.WEB_PORT||3080)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/web.js"]
