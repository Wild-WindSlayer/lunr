# lunr-chatbot 部署指南

服务是常驻 Node 进程，编译后跑 `dist/web.js`。三种部署方式：PM2 / systemd / Docker。
通用前提：填好 `.env`（至少 `DEEPSEEK_API_KEY` 和 `DEEPSEEK_BASE_URL`），先 `npm run build`。

## 健康检查

```
GET /api/health
```

返回 `status`、`uptimeSec`、`queueLength`（待编码队列）、`lastConsolidationDate`（上次巩固日期）、`activeRequests`。
Docker/systemd/监控都打这个端点。

## 方式一：PM2（最简单，推荐先试）

```bash
cd /path/to/lunr/chatbot
npm install --production=false
npm run build
pm2 start dist/web.js --name lunr-chatbot
pm2 save
pm2 startup   # 开机自启，按提示执行它打印的命令
```

```bash
pm2 logs lunr-chatbot       # 看日志
pm2 status                  # 看状态
pm2 reload lunr-chatbot     # 零停机重启（走 SIGTERM 优雅关闭）
pm2 stop lunr-chatbot
```

## 方式二：systemd（Linux 原生）

1. 建用户和目录：

```bash
sudo useradd -r -s /usr/sbin/nologin chatbot
sudo mkdir -p /opt/lunr/chatbot
sudo cp -r . /opt/lunr/chatbot/
sudo chown -R chatbot:chatbot /opt/lunr/chatbot
```

2. 填配置、编译：

```bash
sudo cp /opt/lunr/chatbot/.env.example /opt/lunr/chatbot/.env
sudo vi /opt/lunr/chatbot/.env          # 填 key
cd /opt/lunr/chatbot && sudo -u chatbot npm run build
```

3. 安装服务：

```bash
sudo cp deploy/lunr-chatbot.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now lunr-chatbot
```

```bash
sudo systemctl status lunr-chatbot
sudo journalctl -u lunr-chatbot -f      # 看日志
sudo systemctl restart lunr-chatbot     # 走 SIGTERM 优雅关闭
```

## 方式三：Docker

在**仓库根目录** `d:/aibox/lunr`（因为要 COPY brainMemory 和 chatbot 两个目录）构建：

```bash
docker build -f chatbot/Dockerfile -t lunr-chatbot .
```

运行（环境变量注入，不把 key 打进镜像）：

```bash
docker run -d --name lunr-chatbot \
  -p 3080:3080 \
  -e DEEPSEEK_API_KEY=sk-xxx \
  -e DEEPSEEK_BASE_URL=https://api.deepseek.com \
  -e DEEPSEEK_MODEL=deepseek-chat \
  -v lunr-chatbot-data:/app/chatbot/data \
  lunr-chatbot
```

数据卷 `data/` 挂出来，存 `memory.db`、`sessions.jsonl`、`worker-state.json`，容器重建不丢记忆。

```bash
docker logs -f lunr-chatbot
docker stop lunr-chatbot      # 发 SIGTERM，优雅关闭
```

## 生产化行为说明

- **编译后运行**：`dist/web.js`，不依赖 tsx
- **进程常驻**：编码队列 + 定时巩固都在进程内；重启后自动恢复队列、跨天漏跑会补跑巩固
- **优雅关闭**：收到 SIGTERM 停止接新请求 → 等在途请求完成（最长 `SHUTDOWN_TIMEOUT_MS`）→ 停 Worker（落盘状态）→ 退出
- **错误隔离**：单请求异常不会崩进程；未捕获异常/拒绝都记日志
- **状态落盘**：Worker 队列和巩固日期写到 `data/worker-state.json`（原子写）
