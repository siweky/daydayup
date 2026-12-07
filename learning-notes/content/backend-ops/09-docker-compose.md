---
title: "docker-compose 多服务编排：一次起整套服务"
description: "用一份 docker-compose.yml 编排 web/api/db/redis 四个服务，讲清环境变量注入优先级、depends_on 与 healthcheck 的真实语义，以及日常运维命令"
category: "backend-ops"
date: "2026-12-07"
---

## 一、为什么需要 compose

第 07 篇那条 `docker run` 有 10 行参数。你的项目有 4 个服务，开机就要执行 4 条这样的命令，还要保证顺序、网络、卷都对。改一个环境变量得重新拼命令。

`docker compose` 把这些写进一个 YAML 文件，之后你的全部心智变成两条命令：

```bash
docker compose up -d      # 按文件描述把整套服务起起来
docker compose down       # 停掉并移除
```

它的价值不只是省事：**这份文件就是基础设施代码**。它能进 Git、能被别人复现、能在 CI 里跑，服务器重装时你不用回忆当初敲了什么。第 10 篇的部署链路整个建立在它之上。

## 二、完整示例（统一环境的四个服务）

```yaml
# 文件：/srv/daydayup/docker-compose.yml
name: daydayup            # 项目名，决定默认网络名与卷前缀（compose v2 才支持这个字段）

x-defaults: &defaults       # 以 x- 开头的键是自定义扩展字段，compose 会忽略它本身
  restart: unless-stopped   # &defaults 是 YAML 锚点，服务里用 <<: *defaults 合并进来
  logging:
    driver: json-file
    options:
      max-size: "10m"       # 单个日志文件最大 10MB
      max-file: "3"         # 最多留 3 个，超出自动轮转 —— 生产必配，否则日志会写满磁盘

services:

  web:
    <<: *defaults           # 公共项合并进来；服务里再写同名键会覆盖它
    image: ghcr.io/siweky/daydayup-web:${WEB_TAG:-1.4.2}
    #   tag 用变量而不是写死，换版本只改环境变量、不改文件（第四节解释，第 10 篇的回滚靠它）
    container_name: daydayup-web
    # 只绑回环，由宿主机 Nginx 反代对外（第 01 篇的约定）
    ports:
      - "127.0.0.1:3000:3000"
    environment:
      NODE_ENV: production
      NUXT_PUBLIC_API_BASE: /api
      DATABASE_URL: postgres://${POSTGRES_USER}:${POSTGRES_PASSWORD}@daydayup-db:5432/${POSTGRES_DB}
      #   ${VAR} 由 compose 在解析阶段用同目录 .env 的值替换，容器最终拿到的是完整连接串
      #   （Node 进程不会自己做变量展开，所以这里必须写单 $，见第四节 ②）
      REDIS_URL: redis://daydayup-redis:6379
    depends_on:
      api:
        condition: service_healthy
      redis:
        condition: service_started
    networks: [daydayup_net]
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 20s
    deploy:
      resources:
        limits:
          memory: 512M    # 上限，超了会被 OOMKill（第 07 篇的 137）
          cpus: "1.0"

  api:
    <<: *defaults
    image: ghcr.io/siweky/daydayup-api:${API_TAG:-1.4.2}
    container_name: daydayup-api
    ports:
      - "127.0.0.1:8080:8080"
    env_file: .env        # 从宿主机文件整批注入，见第四节
    volumes:
      - ./uploads:/app/uploads          # bind mount：上传目录放宿主，重建镜像不丢
      - /etc/localtime:/etc/localtime:ro
    depends_on:
      db:
        condition: service_healthy
    networks: [daydayup_net]
    healthcheck:
      test: ["CMD", "python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8080/health',timeout=3).status==200 else 1)"]
      interval: 30s
      timeout: 5s
      retries: 3
      start_period: 15s

  db:
    <<: *defaults
    image: postgres:16-alpine
    container_name: daydayup-db
    environment:
      POSTGRES_USER: ${POSTGRES_USER}
      POSTGRES_PASSWORD: ${POSTGRES_PASSWORD}
      POSTGRES_DB: ${POSTGRES_DB}
      # 这里的 ${VAR} 由 compose 从同目录 .env 读取（不写 $$ 是「compose 解析期展开」）
      TZ: Asia/Shanghai
    volumes:
      - daydayup_db_data:/var/lib/postgresql/data    # 具名卷：删容器不丢数据
    networks: [daydayup_net]
    # 有意不写 ports —— 数据库端口不出宿主机，只有 web/api 能通过服务名访问
    healthcheck:
      test: ["CMD-SHELL", "pg_isready -U ${POSTGRES_USER} -d ${POSTGRES_DB}"]
      interval: 10s
      timeout: 5s
      retries: 5
      start_period: 10s

  redis:
    <<: *defaults
    image: redis:7-alpine
    container_name: daydayup-redis
    command: ["redis-server", "--appendonly", "yes", "--maxmemory", "256mb", "--maxmemory-policy", "allkeys-lru"]
    volumes:
      - daydayup_redis_data:/data
    networks: [daydayup_net]
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 10s
      timeout: 3s
      retries: 5

networks:
  daydayup_net:
    driver: bridge
    name: daydayup_net      # 固定名字，否则默认会带上项目前缀变成 daydayup_daydayup_net

volumes:
  daydayup_db_data:
  daydayup_redis_data:
```

启动与验证：

```bash
cd /srv/daydayup
docker compose config            # ⚠️ 第一步永远是它：校验语法 + 打印变量展开后的最终结果
docker compose up -d             # 拉镜像、建网络、建卷、按序启动
docker compose ps
# NAME            IMAGE                           STATUS                   PORTS
# daydayup-api    ghcr.io/siweky/daydayup-api:1.4.2   Up 40 seconds (healthy)  127.0.0.1:8080->8080/tcp
# daydayup-db     postgres:16-alpine                Up About minute (healthy)  5432/tcp
# daydayup-redis  redis:7-alpine                    Up About minute (healthy)  6379/tcp
# daydayup-web    ghcr.io/siweky/daydayup-web:1.4.2   Up 20 seconds (healthy)  127.0.0.1:3000->3000/tcp

docker compose up -d 2>&1 | tail -20   # 只想看这次的输出而不是持续跟踪时用 tail
```

> **`db` 那行端口显示 `5432/tcp` 而没有 `->`**，正说明它没有对宿主机暴露，只能在 `daydayup_net` 内部被访问。这是好事。

## 三、depends_on 的真实语义（最大误区）

```yaml
depends_on:
  - db
```

这一条**只保证「db 容器先启动」，不保证「db 已经能用」**。容器启动 ≠ postgres 完成初始化并监听 5432，中间有几秒窗口。所以常见现象是：api 比 db 早起来，连不上数据库，然后 crash，然后 restart 反复，看起来像随机故障。

正确写法是 `depends_on` + `healthcheck` 组合：

```yaml
depends_on:
  db:
    condition: service_healthy    # 等 healthcheck 通过才启动我
```

三种 condition：

| 值 | 含义 | 用在哪 |
|---|---|---|
| `service_started` | 对方启动了就行（默认） | 无依赖关系但仍需启动顺序，如 redis 缓存 |
| `service_healthy` | 等对方 healthcheck 变 healthy | 数据库、需要预热的服务 |
| `service_completed_successfully` | 等对方**成功退出**（退出码 0） | 一次性初始化任务，如跑 migration |

被依赖方必须定义 `healthcheck`，否则 `service_healthy` 会直接报错：

```text
service "db" depends on undefined service "databse": invalid compose project
service "api" depends on service "db" which is undefined because no healthcheck is defined
```

> 即便有了 healthcheck，也建议应用侧写重试连接。健康检查有 10 秒粒度，网络抖动也可能瞬间失败。

## 四、环境变量的三层优先级

同一个变量可能在三个地方出现，优先级从高到低：

```text
1. shell 里 export 的           FOO=bar docker compose up -d     ← 临时覆盖、CI 注入用这个
2. compose 文件 environment:    写在服务里
3. env_file: .env               整批导入
```

`.env` 文件放在 **docker-compose.yml 同目录**，compose 会自动读取：

```bash
# 文件：/srv/daydayup/.env   （权限务必 600，且加进 .gitignore）
POSTGRES_USER=daydayup
POSTGRES_PASSWORD=实际密码不要用默认值
POSTGRES_DB=daydayup
REDIS_URL=redis://daydayup-redis:6379/0
SECRET_KEY=随机 32 位十六进制
WEB_TAG=1.4.2      # 镜像版本也放这里，第 10 篇发布与回滚就是改这一行
API_TAG=1.4.2
```

```bash
chmod 600 /srv/daydayup/.env
chown deploy:deploy /srv/daydayup/.env
grep -q '\.env' .gitignore || echo '.env' >> .gitignore   # 千万别提交

# 生成随机密钥的常用一行
openssl rand -hex 32
```

两个容易混淆的点：

```bash
# ① ${VAR:-默认值} 语法可在 compose 文件里给缺省
image: ghcr.io/siweky/daydayup-web:${WEB_TAG:-1.4.2}
# 部署时换版本只要:  WEB_TAG=1.4.3 docker compose up -d  （不用改文件！第 10 篇靠这个）

# ② 转义：$ 在 compose 文件里默认会被展开
environment:
  BAD:  $POSTGRES_PASSWORD     # compose 解析期替换成宿主机的值，没有就变空字符串
  GOOD: $$POSTGRES_PASSWORD    # 传给容器，由容器内的 shell 处理
```

改完 `.env` 之后：

```bash
docker compose up -d          # ✅ 检测到配置变化，重建受影响的容器
docker compose restart        # ❌ 不会重读 .env，只是重启同一批容器（进程环境变量是启动时定死的）
```

> 这是真实踩过率极高的一条：改 `.env` 后用 `restart` 然后困惑「为什么没生效」。因为环境变量在容器**创建**时注入，必须 `up -d`（重建）才行。

## 五、日常运维命令

```bash
# 查看
docker compose ps                    # 本项目服务状态（不用记容器名）
docker compose ps --all              # 含已退出的
docker compose top                   # 每个服务里的进程
docker compose config                # 最终展开的配置，排环境变量问题的第一命令
docker compose images                # 各服务用的镜像与 tag

# 日志
docker compose logs -f --tail 100          # 所有服务混排，带服务名前缀
docker compose logs -f api web             # 只看指定服务
docker compose logs --since 10m --timestamps api

# 进入与执行
docker compose exec api bash               # 进容器（compose v2 是 exec，不是老版的 `exec`）
docker compose run --rm migrate bundle exec rake db:migrate
#   run 创建一个一次性容器，跑完就结束；--rm 跑完删掉，最适合执行迁移/回填任务

# 变更
docker compose up -d                       # 配置或 image 变了就重建对应容器，其他的不动
docker compose up -d --build               # 用本地 Dockerfile 重新构建镜像再起
docker compose up -d --force-recreate web  # 什么都不改也强行重建 web（调试挂载时有用）
docker compose pull                        # 拉最新镜像（tag 不变时 latest 需要它才更新）
docker compose restart api                 # 只重启，不重建
docker compose stop / start                # 停但不删（容器和卷都保留）
docker compose kill                        # SIGKILL，stop 无效时的最后手段

# 规模与清理
docker compose up -d --scale api=3         # 起 3 个 api 实例（需去掉 container_name，端口不能写死）
docker compose down                        # 停 + 删容器 + 删网络，⚠️ 具名卷保留
docker compose down -v                     # ☠️ 连卷一起删，数据库清空。生产禁止随手敲
docker compose down --rmi all              # 顺带删镜像
```

> `down` 与 `stop` 的区别要说清：`stop` 之后 `up -d` 会原样拉起旧容器；`down` 删了容器，`up -d` 是重新创建。**任何 image 或 environment 的改动都要求 `up -d`（隐含重建），`start`/`restart` 不会应用新配置。**

## 六、几个真正省事的进阶写法

### profiles：把一次性任务藏起来

```yaml
services:
  backup:
    image: postgres:16-alpine
    profiles: ["ops"]              # 平时 up 不会带它
    volumes:
      - daydayup_db_data:/from:ro
      - /srv/daydayup/backups:/to
    command: sh -c "tar czf /to/db-$(date +%F).tar.gz -C /from ."
```

```bash
docker compose up -d                       # backup 不启动
docker compose --profile ops run --rm backup   # 手动执行一次备份
```

### 覆盖文件：区分开发与生产

```yaml
# docker-compose.override.yml —— 同目录存在时自动叠加，只写差异
services:
  api:
    build: ./api              # 本地开发用源码构建而不是仓库镜像
    volumes:
      - ./api/app:/app/app:ro # 改代码不用重建镜像
    environment:
      DEBUG: "true"
```

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d
#   -f 显式指定多份，后者覆盖前者；生产环境用 -f 而不用 override 更可控
#   记得配合环境变量：COMPOSE_PROJECT_NAME=daydayup
```

### 容器名与服务名

```yaml
api:
  container_name: daydayup-api    # 宿主机上 docker ps 看到的名字
```

服务在容器网络里的主机名是**服务名**（`api`），不是容器名。两者都写时，`daydayup-api` 和 `api` 都能解析。配置里统一写 `daydayup-api`（第 01 篇约定的名字）最保险。

## 七、出问题先看哪里

| 报错 / 现象 | 原因 | 处理 |
|---|---|---|
| `yaml: line 23: found character that cannot start any token` | 缩进里混了 Tab | YAML 只能用空格，编辑器打开「显示空白字符」 |
| `service "web" refers to undefined volume daydayup_db_data` | 顶层 `volumes:` 忘了声明 | 具名卷必须在文件末尾登记 |
| `network daydayup_net declared as externally..., not found` | 网络写了 `external: true` 但没手动创建 | `docker network create daydayup_net` 或去掉 external |
| `dependency failed to start: container daydayup-db is unhealthy` | healthcheck 没过 | `docker logs daydayup-db`，多半是密码/权限/磁盘问题 |
| `standard_init_linux_stop: exec user process caused "no such file or directory"` | 脚本是 CRLF 换行，或基础镜像里没有那个解释器 | 转成 LF；`#!/bin/sh` 而不是 `#!/bin/bash`（alpine 没 bash） |
| 端口 `Bind for 127.0.0.1:3000 failed: port is already allocated` | 上一个同名容器或宿主进程占着 | `docker compose ps -a` / `ss -lntp \| grep 3000` |
| `pull access denied for ghcr.io/...` | 私有镜像未登录 | `docker login ghcr.io` |
| 改了 compose 没效果 | 只 `restart` 没 `up -d` | `docker compose up -d` 让 compose 自己判断重建哪些 |
| 服务间连不上 `Name or service not known` | 不在同一网络 / 用了 `localhost` | 容器里 `localhost` 指自己，必须写服务名 |

**排查顺序（compose 版）**：`config` 看展开结果 → `ps` 看谁 unhealthy → `logs --tail 100 <那个服务>` → `exec` 进去手动 `curl` 依赖服务 → `network inspect` 确认在同一网络。

## 动手任务

1. 把本篇第二节写进 `/srv/daydayup/docker-compose.yml`，然后做两处删减以适配本地：把 `web` 的 `image:` 改成第 08 篇构建出的 `daydayup-web:1.4.2`（本地没有 ghcr 上的私有镜像），并整块删掉 `api` 服务以及 `web.depends_on.api`。目标是 `docker compose config` 无报错，且 `docker compose up -d` 一次起 web + db + redis 三个服务。
2. 删掉 `db` 的 `healthcheck`，并在 `web` 的 `depends_on` 里加一行 `db: { condition: service_healthy }`（第 1 题把 `api` 删了也能复现），执行 `docker compose up -d` 抄下报错原文，再改回来。
3. 修改 `.env` 里的 `POSTGRES_DB`，分别用 `docker compose restart` 和 `docker compose up -d` 各试一次，用 `docker inspect -f '{{json .Config.Env}}' daydayup-db | tr ',' '\n' | grep POSTGRES_DB` 证明只有后者生效。
4. 加一个 `profiles: ["ops"]` 的 backup 服务，把数据库卷备份到 `/srv/daydayup/backups/`，手动跑一次并确认 tar 包存在、大小合理。
5. 用 `docker compose down` 再 `up -d`，验证数据仍在（卷没被删）；然后单独试 `docker compose down --remove-orphans`，理解它清理的是什么（不在文件里但属于本项目标签的遗留容器）。

参考：[Compose file 规范](https://docs.docker.com/compose/compose-file/)、[Compose CLI 命令](https://docs.docker.com/reference/cli/docker/compose/)、[Compose 环境变量](https://docs.docker.com/compose/environment-variables/)

下一篇把前面所有东西串成一条上线流程：[部署实战：从本地构建到上线与回滚](/backend-ops/10-deploy-in-practice)。
