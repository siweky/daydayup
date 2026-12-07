---
title: "Dockerfile、数据卷与端口映射"
description: "从零写出本站的 Dockerfile（静态版与 SSR 版）、理解多阶段构建与 .dockerignore、分清 volume 与 bind mount，并把端口映射的四个方向彻底讲透"
category: "backend-ops"
date: "2026-12-07"
---

## 一、Dockerfile 是什么

一个纯文本清单，写下「怎么把代码变成一个镜像」。它的每一条指令产生一层，`docker build` 从上往下执行并缓存。

给本站写一个最小可跑的 SSR 版本（本站是 Nuxt 4 + Nitro，产物在 `.output/`）：

```dockerfile
# 文件：learning-notes/Dockerfile
FROM node:20-slim AS builder          # 起一个基础镜像，AS 给它命名，供后面 COPY --from 引用
WORKDIR /app                          # 之后所有相对路径都在容器内 /app 下

COPY package*.json ./                 # ① 先只复制依赖清单
RUN npm ci                            # ② 装依赖 —— 这两行构成「慢但很少变」的层

COPY . .                              # ③ 再复制源码，只有这一层及之后会因改代码而重建
RUN npx nuxi generate                 # 生成 .output/（本项目实际用的构建命令）

FROM node:20-slim                     # 第二个 FROM = 全新的一叠层，前面那些都不带过来
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app/.output ./.output   # 只把构建产物从 builder 层捞过来

EXPOSE 3000                           # 只是文档说明：这个镜像服务在 3000。不会真的开端口！
USER node                             # 用非 root 运行，容器被突破时损失小一点
CMD ["node", ".output/server/index.mjs"]    # 容器启动时执行的前台命令
```

**最后一条指令的语义值得单独记**：`CMD` 是容器默认启动命令（可被 `docker run` 后面的参数覆盖），`ENTRYPOINT` 是不可覆盖的入口（`docker run` 传的东西变成它的参数）。日常应用镜像用 `CMD` 就够；只有做「CLI 工具镜像」时才用 `ENTRYPOINT`。

### 缓存是怎么失效的

```bash
docker build -t daydayup-web:1.4.2 .
# => Step 5/10 : COPY . .          → 缓存失效，从这里开始重建
# => Step 6/10 : RUN npx nuxi generate  → 因为上一层变了，也要重跑
# 前面的 FROM / COPY package*.json / RUN npm ci 全部 CACHED
```

理解这一条，就会明白上面那个 `COPY package*.json` → `RUN npm ci` → `COPY . .` 的顺序为什么是**硬性最佳实践**：把「最慢且最少变」的层放前面。反之如果你把 `COPY . .` 写在 `npm ci` 前面，任何一行代码改动都会触发重装依赖，CI 时间翻几倍。

## 二、静态版 Dockerfile：更省内存的做法

本站其实完全可以是纯静态（`nuxi generate` 出 `.output/public`）。这种情况下不必跑 Node 服务，交给 Nginx 容器：

```dockerfile
FROM node:20-slim AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npx nuxi generate

FROM nginx:1.27-alpine
COPY --from=builder /app/.output/public /usr/share/nginx/html
# baseURL=/daydayup/ 导致产物里有一层 daydayup/ 目录，所以站点根是
# /usr/share/nginx/html/daydayup/，Nginx 配置里要写 root /usr/share/nginx/html;
COPY nginx/default.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
# nginx 默认会 fork 到后台，容器会立刻退出 —— 必须用 daemon off 让它待在前台
```

镜像大约 25MB，比 SSR 版小一个数量级，也不吃 Node 的内存。代价：没有 SSR、没有服务端 API 路由（`server/api/*.ts` 全部失效）。**这是你在第 10 篇要做的第一个架构决策**：静态托管还是容器 SSR。

## 三、`.dockerignore`：别让这些进构建上下文

`docker build .` 会把当前目录**整个打包发给 Docker 守护进程**。有 `node_modules` 和 `.git` 的前端项目，这一步能慢到几十秒、内存吃到几个 G。

```text
# 文件：learning-notes/.dockerignore
node_modules
.nuxt
.output
dist
.git
.github
*.log
.env
.env.*
.DS_Store
```

> 特别强调 `.env`：镜像层是公开的，任何拿到镜像的人都能 `docker history` 或 `docker run --entrypoint cat` 把里面的密钥读走。**密钥永远通过运行时环境变量注入，绝不 COPY 进镜像。**

## 四、构建、打标、推送

镜像命名规范：`仓库/名字:版本`。别全用 `latest`——那是回滚做不了的根源。

```bash
docker build -t daydayup-web:1.4.2 -t daydayup-web:latest .
#   -t 可重复，一次打两个标签：具体版本用于回滚锚点，latest 用于「最新」引用

docker images
# REPOSITORY      TAG     IMAGE ID       SIZE
# daydayup-web    1.4.2   f6e5d4c3b2a1   185MB
# daydayup-web    latest  f6e5d4c3b2a1   185MB     ← 同一个 ID，只是两个名字

docker tag daydayup-web:1.4.2 ghcr.io/siweky/daydayup-web:1.4.2
# 推到自己的仓库前必须带完整仓库名前缀

echo $GH_TOKEN | docker login ghcr.io -u siweky --password-stdin
#   --password-stdin 从标准输入读密码，避免密钥进 shell 历史和 ps 列表
docker push ghcr.io/siweky/daydayup-web:1.4.2

docker history daydayup-web:1.4.2      # 看每一层的指令和大小，镜像过大时用来定位元凶
docker build --no-cache -t daydayup-web:1.4.3 .
#   --no-cache 忽略所有缓存全量重建，「改了没生效」时用来排除缓存嫌疑
docker build --progress=plain .        # 默认是折叠输出，排错时打全
```

> 常见报错：
> - `ERROR: failed to solve: failed to compute cache key: failed to calculate checksum of ref: "/package-lock.json": not found` —— `COPY package*.json` 没匹配到文件，通常是构建上下文目录不对。确认你在 `learning-notes/` 下执行 `docker build .`，或写成 `docker build -f learning-notes/Dockerfile learning-notes`。
> - `denied: requested access to the resource is denied` ——push 前没 `docker login`，或包名大小写与 GHCR 要求不符（GHCR 要求全小写）。
> - `executable file not found in $PATH` 于 CMD —— Windows 换行符（CRLF）写进了 shell 脚本。`.gitattributes` 加 `*.sh text eol=lf`。

## 五、数据卷：容器删了数据还在

### 三种挂载方式

```bash
# A. 具名卷（推荐用于数据库）——数据由 Docker 管理，在 /var/lib/docker/volumes/ 下
docker run -v daydayup_db_data:/var/lib/postgresql/data postgres:16-alpine

# B. Bind mount（推荐用于「我要改配置文件」）——直接映射宿主机某个路径
docker run -v /srv/daydayup/nginx.conf:/etc/nginx/nginx.conf:ro nginx:1.27-alpine
#   :ro 只读挂载，容器改不了宿主文件，误操作时能救命

# C. tmpfs —— 内存文件系统，重启即清空，适合放临时密钥/会话
docker run --tmpfs /tmp: size=64m,mode=1777 daydayup-api
```

新写法用 `--mount`，语义更清楚（长命令和 compose 里推荐）：

```bash
docker run --mount type=volume,source=daydayup_db_data,target=/var/lib/postgresql/data postgres:16-alpine
#   type=volume|bind|tmpfs  source=卷名或宿主绝对路径  target=容器内路径
```

**为什么生产上数据库用 volume 而不是 bind mount**：bind mount 的路径权限由宿主机决定，postgres 镜像里是 `postgres` 用户（UID 999）在写数据目录，很容易遇到 `initdb: data directory has wrong ownership`。volume 由 Docker 负责初始化权限。反过来，配置文件用 bind mount 最合适——你在宿主机上 `vim` 改完 `restart` 就生效。

### 卷的运维命令

```bash
docker volume ls
docker volume inspect daydayup_db_data
# [ { "Name": "daydayup_db_data", "Driver": "local",
#     "Mountpoint": "/var/lib/docker/volumes/daydayup_db_data/_data", ... } ]
docker volume du                      # 各卷占用（新版 Docker 支持）
docker run --rm -v daydayup_db_data:/from -v "$(pwd)":/to alpine \
  tar czf /to/db-backup-20261207.tar.gz -C /from .
#   --rm 容器跑完自动删除，做一次性备份任务的标准写法
```

> `docker rm <container>` 默认**不会**删除具名卷，所以删容器后重建数据还在（第 07 篇练习 4 验证过）。但 `docker compose down -v` 会删卷，`docker system prune --volumes` 会删未使用卷——这两条是数据丢失的主要来源。

## 六、端口映射：四个方向一次讲清

新手在 `-p` 上翻车，是因为没分清「宿主侧」和「容器侧」。

```text
docker run -p 127.0.0.1:3000:3000 daydayup-web
            └────┬─────┘ └─┬─┘ └─┬─┘
            绑哪个网卡   宿主端口  容器内程序监听的端口

浏览器 → 203.0.113.10:3000 → [Docker 把包转投到容器的 eth0:3000] → 容器里的 node
```

| 写法 | 效果 | 何时用 |
|---|---|---|
| `-p 3000:3000` | 等价 `0.0.0.0:3000→3000`，**公网可访问** | 只有 Nginx 这类对外服务该这么写 |
| `-p 127.0.0.1:3000:3000` | 只绑回环，公网打不进来 | 本模块的 web/api 全用这种，由 Nginx 反代对外 |
| `-p 3000` | 宿主随机高端口 | 临时测试，`docker port` 查分到了哪个 |
| `--network host` | 不映射，容器直接用宿主网络栈 | 性能敏感或要处理大量入站连接；会破坏容器名解析，慎用 |
| 不写 `-p` | 容器端口只在容器网络内可达 | **数据库、Redis 的正确做法**（第 01 篇约定） |

两个必须知道的陷阱：

```bash
# 陷阱 1：容器里的程序自己绑在 127.0.0.1，外面的 -p 也救不了
node server.js --host 127.0.0.1    # ❌ 只能容器内部访问
node server.js --host 0.0.0.0      # ✅ 绑全部，再配合 -p 127.0.0.1:3000:3000 做宿主侧限制
# Nitro/Nuxt 默认就是 0.0.0.0，无需处理；Vite 开发服务器要显式 --host

# 陷阱 2：EXPOSE 不开端口
# Dockerfile 里写 EXPOSE 3000，运行时必须仍然 -p 才能对外访问。EXPOSE 只是元数据 + 给
# --publish-all(-P) 一个参考，仅此而已。
docker run -P ghcr.io/siweky/daydayup-web:1.4.2   # -P 把 EXPOSE 的端口全随机映射到宿主
```

验证映射有没有生效：

```bash
docker port daydayup-web
# 3000/tcp -> 127.0.0.1:3000
ss -lntp | grep 3000
# LISTEN 0 4096 127.0.0.1:3000 0.0.0.0:*  users:(("docker-proxy",pid=...,fd=...))
#   注意进程名是 docker-proxy 而不是 node —— 映射生效后是 Docker 在替你监听
```

## 七、给镜像加健康检查

第 09 篇的 `depends_on: condition: service_healthy` 依赖它：

```dockerfile
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
#   --interval 每 30 秒探测一次
#   --timeout   单次超过 5 秒算失败
#   --start-period 启动后 20 秒内的失败不计入 retries（给应用冷启动时间）
#   --retries   连续失败 3 次才标记 unhealthy
```

compose 里等价写法更常见（见第 09 篇），两者同时存在时 **compose 的定义覆盖镜像里的**。

```bash
docker inspect -f '{{json .State.Health}}' daydayup-web | jq '.Status, .Log[-1].Output'
# "healthy"
# ""
```

## 八、出问题先看哪里

| 现象 | 先看 | 常见根因 |
|---|---|---|
| build 特别慢 | `docker build --progress=plain` 看卡在哪一步 | 没写 `.dockerignore`，把 `node_modules` 传进上下文 |
| 改了代码行为没变 | 是否忘了重新 build/run；compose 要 `up -d --build` | 用了旧镜像 tag 或缓存 |
| `npm ci` 失败 | `docker build --no-cache --progress=plain` 复制完整报错 | lockfile 与 package.json 不一致（前端最常见） |
| 容器起来就退 | `docker logs --tail 50` | CMD 不是前台进程；缺环境变量 |
| 端口映射不生效 | `docker port` → `ss -lntp` → 容器内程序监听地址 | 程序绑了 `127.0.0.1`；以为 `EXPOSE` 就够 |
| 数据丢了 | `docker volume ls` 里还有没有 | `down -v`、`prune --volumes`，或误用了匿名卷 |
| 权限报错 `EACCES` | 挂载目录的宿主属主与容器 `USER` 是否匹配 | UID 不同；加 `:ro` 后仍想写文件 |

## 动手任务

1. 给本站写一个 SSR 版 Dockerfile（用本篇第一节），构建 `daydayup-web:1.4.2`，用 `docker history` 看层数和每层大小，找出最占空间的一层。
2. 把 `.dockerignore` 删掉重新构建，记录耗时差异，然后加回去。用 `docker build --progress=plain` 观察 `Sending build context` 那一行的体积数字。
3. 跑两个版本对比端口行为：`docker run -d -p 3000:3000 --name t1 daydayup-web:1.4.2` 和 `docker run -d --name t2 daydayup-web:1.4.2`。从你本机分别 `curl` 公网 IP:3000，解释为什么第二个连不上（`docker port t2` 应该输出空）。
4. 写一个带 `HEALTHCHECK` 的镜像，故意让健康检查路径返回 404，用 `docker inspect -f '{{json .State.Health}}'` 观察它从 `starting` → `unhealthy` 的完整过程，并抄下 `.Log` 里的失败输出。
5. 给 `daydayup-db` 做一次备份：用 `docker run --rm -v ... tar` 那条命令，把卷内容打包到宿主机，`docker volume ls` 与 `ls -lh` 双向确认。

参考：[Dockerfile 参考](https://docs.docker.com/reference/dockerfile/)、[构建最佳实践](https://docs.docker.com/build/building/best-practices/)、[Nuxt 官方 Docker 部署](https://nuxt.com/deploy)

下一篇：[docker-compose 多服务编排](/backend-ops/09-docker-compose)。
