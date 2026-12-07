---
title: "Docker 核心概念与常用命令：run、ps、logs、exec、inspect、stats"
description: "用前端能理解的方式讲清镜像与容器的关系，逐个掌握 run/ps/logs/exec/cp/inspect/stats/rm 命令，附真实输出与高频报错"
category: "backend-ops"
date: "2026-12-07"
---

## 一、镜像和容器到底是什么

### 一句话

**镜像是可执行包，容器是这个包跑起来的进程。**

对应到你的日常：`package.json` + `node_modules` + 构建产物 ≈ 镜像；`npm run dev` 起起来的那个东西 ≈ 容器。同一个镜像可以同时跑 5 个容器，就像同一个程序能开 5 个窗口，各自有独立的内存和状态。

### 为什么前端该用它

在你机器上跑得好好的，到服务器上就少个 Python、Node 版本不对、`sharp` 装不上——Docker 把「运行环境」连同你的代码一起打包，从根本上消灭「我本地是好的」。对个人项目还有三个具体收益：

1. **环境可复现**：一台新机器，`docker compose up -d` 就能起完整的四个服务，不用重装 Node/Postgres/Redis。
2. **卸载干净**：删容器删镜像就没了，不会在服务器上留一堆 apt 装的依赖。
3. **回滚廉价**：镜像按版本打 tag，回滚 = 换 tag 重启，秒级（第 10 篇的回滚就建立在这上面）。

### 它和虚拟机不是一回事

```text
虚拟机：Guest OS 完整内核 → 启动几十秒、内存 GB 起步
Docker：共享宿主机内核，容器只是一个被 namespace + cgroup 隔离的进程 → 启动毫秒级
```

所以容器里 `ps` 看到的那个 PID 1 进程，其实就是宿主机上一个普通进程（能看见是因为它处在自己独立的 PID namespace 里）。这也意味着 **Windows 上跑 Linux 容器需要 WSL2**，Docker Desktop 本质就是在一个轻量 Linux VM 里跑容器。

### 分层：为什么改一行代码重建只要 3 秒

镜像是一叠只读层。Dockerfile 的每一条指令产出一层，构建时从上往下比对缓存：

```text
层 1  node:20-slim 基础镜像         ← 不变，缓存命中
层 2  COPY package*.json            ← 只有依赖变了才重建
层 3  RUN npm ci                    ← 最慢的一层，靠上一层的缓存来保护
层 4  COPY . .                      ← 你的源码，每次都变
```

**关键实践**：先只复制 `package.json` 装依赖，再复制源码。顺序颠倒会导致「改一行代码就重装所有依赖」。第 08 篇的 Dockerfile 会具体写。

## 二、安装 Docker（Ubuntu）

```bash
# 官方脚本，自动配源、装 docker-ce / compose 插件
curl -fsSL https://get.docker.com | sudo sh
#   -f 失败时不输出错误页内容  -s 静默  -L 跟随重定向

docker --version          # Docker version 27.3.1, build ce12230
docker compose version    # Docker Compose version v2.29.7  ← 注意中间是空格，不是 docker-compose

# 让自己不用每次都 sudo（否则每条命令都得加 sudo，非常痛苦）
sudo usermod -aG docker $USER
newgrp docker             # 立刻生效，不用重开终端；或者注销重登

docker info | head -20    # 验证：能看到 Server Version 就说明客户端连上了守护进程
```

> 常见报错：
> - `permission denied while trying to connect to the Docker daemon socket at unix:///var/run/docker.sock` —— 上面那条 `usermod` 没执行，或执行后没重新登录。
> - `Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?` ——守护进程没起：`sudo systemctl start docker`；开机自启 `sudo systemctl enable docker`。
> - Windows 上 `docker: command not found` ——装 Docker Desktop 并在 Settings 里启用 WSL2 集成，然后在 WSL 终端里执行。

## 三、七个必须会的命令

### 1. `docker run`：创建并启动一个容器

以统一环境里的数据库为例：

```bash
docker run -d \
  --name daydayup-db \
  --network daydayup_net \
  -e POSTGRES_USER=daydayup \
  -e POSTGRES_PASSWORD='change-me-in-env' \
  -e POSTGRES_DB=daydayup \
  -v daydayup_db_data:/var/lib/postgresql/data \
  -p 127.0.0.1:5432:5432 \
  postgres:16-alpine
# -d                          后台运行，不加会占住当前终端并刷屏日志
# --name                      给容器起名，后续所有命令都用它代替那串随机名
# --network                   加入哪个网络（不存在要先 docker network create daydayup_net）
# -e KEY=value                注入环境变量，容器里的程序读得到
# -v 名字:容器内路径           具名卷挂载，数据存到 Docker 管理的地方而不是容器里
# -p 宿主IP:宿主端口:容器端口    端口映射，绑 127.0.0.1 = 只有本机能连（第 03 篇的约定）
# postgres:16-alpine          镜像名:标签，本地没有就先从仓库拉
```

`run` 成功后终端会打印容器的完整 ID（`a1b2c3d4...`），这就是它的新名字。

> 高频报错：
> - `docker: Error response from daemon: Conflict. The container name "/daydayup-db" is already in use` ——同名容器已存在（**已停止的容器也占名字**）。`docker rm daydayup-db` 删掉，或用 `docker start` 启动旧的。
> - `Bind for 0.0.0.0:5432 failed: port is already allocated` ——宿主 5432 被占，`ss -lntp | grep 5432` 找到；本机装过 postgres 就改用别的宿主端口。
> - `Unable to find image 'foo:bar' locally` + `pull access denied` ——镜像名/标签写错，或私有仓库没 `docker login`。
> - 容器启动后立刻消失（`docker ps` 看不到）——这是**最常见的新手困惑**，主进程退出了。见下一小节。

### 2. `docker ps`：现在跑着什么

```bash
docker ps
# CONTAINER ID   IMAGE                    NAMES         STATUS                 PORTS
# a1b2c3d4e5f6   postgres:16-alpine       daydayup-db   Up 2 minutes healthy   127.0.0.1:5432->5432/tcp
# f6e5d4c3b2a1   daydayup-web:1.4.2       daydayup-web  Up 2 minutes           127.0.0.1:3000->3000/tcp

docker ps -a              # -a 含已退出的，找「刚才那个容器怎么没了」必用
docker ps --format '{{.Names}}\t{{.Status}}'   # 只要名字和状态，脚本友好
docker ps -q              # 只要 ID，配合 xargs 批量操作
docker stats --no-stream  # 一次性看各容器 CPU/内存/网络/IO（下面第 7 条细讲）
```

`STATUS` 字段的读法：

| 显示 | 含义 |
|---|---|
| `Up 2 minutes` | 正常在跑 |
| `Up 2 minutes (health: starting)` | 有 healthcheck，还在初次探测 |
| `Up 2 minutes (healthy)` / `(unhealthy)` | 健康检查结论，`unhealthy` 是最有价值的告警信号 |
| `Restarting (1) 5 seconds ago` | **在无限重启**，容器一崩 systemd 式策略就拉起来。立刻看 logs |
| `Exited (0) 3 minutes ago` | 正常退出，代码 0 |
| `Exited (137) ...` | 137 = 128+9 = 被 SIGKILL，**内存超限被 OOM Killer 杀掉**的概率最高 |
| `Exited (1) ...` | 应用自己报错退出，看日志最后几行 |

### 3. `docker logs`：容器的输出（你的第一现场）

容器里进程写到 stdout/stderr 的东西，Docker 帮你收集起来。**这是排障第一入口**——后端服务的所有报错都在这里，不在什么 `.log` 文件里。

```bash
docker logs daydayup-api
docker logs --tail 100 daydayup-api      # 只要最后 100 行，日常默认用它
docker logs -f daydayup-api              # -f 实时跟踪，等价 tail -f，Ctrl+C 退出
docker logs --since 30m daydayup-api     # 最近 30 分钟
docker logs --until "2026-12-07T16:00:00" --tail 200 daydayup-api
docker logs -t daydayup-api              # -t 每行前加时间戳，和 access log 对齐时必带
docker logs --timestamps --since 2026-12-07T16:40:00 daydayup-web | grep -i error
```

> 报错 `Error response from daemon: configured Logging Driver = jsonfile ... no such file or directory` 或 `you must run docker logs with at least one container` ——前者是日志文件被外部误删（重启容器会重建），后者是忘了传容器名。
>
> 输出是二进制乱码或超长 JSON：Docker 默认把日志存成 JSON 行格式（`/var/lib/docker/containers/<id>/<id>-json.log`），`docker inspect` 能看到路径。生产必须配日志轮转，见下面第 8 条。

### 4. `docker exec`：钻进正在运行的容器

```bash
docker exec -it daydayup-web sh
# -i 保持标准输入打开（能交互）  -t 分配一个伪终端（有提示符、颜色）
# 进去后提示符变成 /app #，注意这是容器内部的世界
ls -la          # 看到的是镜像里的目录，不是你宿主机的
node -v         # 容器内的 Node 版本，和你本机可能完全不同
exit            # 退出。注意：exit 不会停止容器，它只是关掉这个新进程

# 不进交互，直接执行一条命令拿结果
docker exec daydayup-web cat .output/nitro.json
docker exec daydayup-db psql -U daydayup -d daydayup -c '\dt'
#   -c 执行一条 SQL/命令后退出，比进 psql 手敲更适合脚本
docker exec -u root daydayup-api apt-get -y install curl
#   -u root 以 root 身份进（默认用户可能装不了东西）
```

> 报错 `container ... is not running` ——容器已经退出了，`exec` 只能用于运行中的容器。想看一个已死容器里的文件，用 `docker create` + `docker cp`，或直接 `docker logs`。
> 报错 `exec: "sh": executable file not found` ——镜像是 scratch/distroless 或 alpine 里没 bash。改用 `sh`，还没有就只能靠 logs 和 `inspect`。

### 5. `docker cp`：容器与主机之间拷文件

```bash
docker cp daydayup-api:/app/config.yaml ./config.yaml        # 容器 → 主机
docker cp ./nginx.conf daydayup-web:/etc/nginx/conf.d/default.conf
docker cp daydayup-db:/var/lib/postgresql/data ./db-backup    # 整个目录也行

# 容器正在运行时改配置通常需要重启才生效
docker restart daydayup-web
```

反向提醒：**别把 `docker cp` 当部署手段**。改文件进运行中的容器，下次重建就没了。它只适合临时取日志、导数据、调试。正式改动要走镜像（第 08 篇）或挂载卷。

### 6. `docker inspect`：容器的所有元数据

「端口到底映射到哪、IP 是多少、挂载了哪些卷、进程为什么退出」——全部在这里。

```bash
docker inspect daydayup-web                    # 完整 JSON，很长

# 用 --format 精准取字段，这是 inspect 的正确用法
docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' daydayup-web
# 172.18.0.3
docker inspect -f '{{json .NetworkSettings.Ports}}' daydayup-web
# {"3000/tcp":[{"HostIp":"127.0.0.1","HostPort":"3000"}]}
docker inspect -f '{{json .Mounts}}' daydayup-db
# [{"Type":"volume","Name":"daydayup_db_data","Source":"/var/lib/docker/volumes/daydayup_db_data/_data",...}]
docker inspect -f '{{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}}' daydayup-api
# exited exit=137 oom=true       ← 一眼确认是被内存杀掉的
```

配合 `jq` 更好读：

```bash
docker inspect daydayup-web | jq '.[0].Config.Env'      # 看注入的环境变量（注意可能有密钥）
docker inspect daydayup-web | jq '.[0].HostConfig.RestartPolicy'
# {"Name":"unless-stopped","MaximumRetryCount":0}
```

### 7. `docker stats`：实时资源

```bash
docker stats
# CONTAINER ID   NAME           CPU %   MEM USAGE / LIMIT     MEM %   NET I/O        BLOCK I/O
# f6e5d4c3b2a1   daydayup-web   2.31%   182.4MiB / 1.9GiB     9.60%   1.2MB/3.4MB    0B/45.2MB
docker stats --no-stream                       # 打一次就退出，适合贴进排查记录
docker stats daydayup-db daydayup-redis        # 只看指定容器
```

`MEM USAGE / LIMIT` 里 LIMIT 是容器可用上限。**内存 % 逼近 100% 之后就是 OOMKilled（退出码 137）**，这是 Node 服务半夜挂掉的头号原因。临时缓解：`docker update --memory 512m --memory-swap 768m daydayup-web`；根治是让应用别泄漏，或加 swap / 换大内存机器。

### 8. `docker rm` / `rmi` / `prune`：清理

```bash
docker rm daydayup-web              # 删除已停止的容器（运行中要加 -f，等于 kill + rm）
docker rm -v daydayup-db            # -v 连它专属的匿名卷一起删（具名卷不会）
docker rmi daydayup-web:1.4.1       # 删镜像标签，层被别的镜像引用时不会真删
docker system df                    # 先看占用，别一上来就 prune
docker system prune                 # 删停止的容器、悬空镜像、未用网络（会二次确认）
docker system prune -a --volumes    # ⚠️ 连「当前没在用」的镜像和卷一起删
```

> `docker system prune -a --volumes` 是全模块最危险的一条命令。它会把你**没在运行但还想要的数据卷**（比如 `daydayup_db_data`）删掉，数据库内容随之消失。执行前务必 `docker volume ls` 确认，生产上永远不要手滑。

## 四、容器为什么一启动就退出

这是新手最困惑的现象，原因永远是同一句话：**容器活着 = 它的主进程（PID 1）活着**。

```bash
docker run -d alpine echo "hi"
# 立即退出：echo 执行完，进程结束，容器使命完成。这不是 bug，是设计。
```

真实案例对照：

| 你的命令 | 结果 | 修法 |
|---|---|---|
| `docker run -d daydayup-web npm run dev` | 可能立刻退出 | 前台运行的进程才对；`npm run dev` 在某些 shell 下会 fork 后自己退出 |
| `docker run -d nginx` | 正常 | 官方镜像的 CMD 就是前台运行 |
| `docker run -d postgres:16-alpine` | 正常 | 同上 |
| `docker run -d myimage bash` | 秒退 | 没有 stdin，bash 立刻结束。加 `-it` 就不退（但那是调试，不是部署） |

排查路径固定：`docker logs --tail 50 <name>` → 十有八九能看到应用的报错（端口占用、环境变量缺失、连接不上数据库）。日志是空的，说明进程根本没跑起来，看 `docker inspect -f '{{.State.ExitCode}} {{.State.Error}}'`。

## 五、网络：容器之间怎么找到彼此

```bash
docker network create daydayup_net
docker network ls
docker network inspect daydayup_net | jq '.[0].Containers | map(.Name)'
# ["daydayup-web","daydayup-api","daydayup-db","daydayup-redis"]
```

同一自定义网络里的容器，**可以直接用容器名当主机名互访**：

```bash
docker exec daydayup-web curl -s http://daydayup-api:8080/health
# 不需要知道对方 IP，Docker 内置 DNS 会把 daydayup-api 解析成 172.18.0.x
```

这正是第 01 篇约定「db/redis 不映射端口」能成立的原因：Nginx 和后端服务在容器网络里互通，公网完全看不到 5432。反过来，如果容器**不在**同一网络，就会出现 `Could not resolve host: daydayup-db`。

## 六、出问题先看哪里（容器篇顺序）

| 现象 | 命令 | 判读 |
|---|---|---|
| 容器不见了 | `docker ps -a` | 看 STATUS 的退出码：137=OOM，1=应用报错，0=正常结束 |
| 反复重启 | `docker logs --tail 100 <name>` | 最后几行通常是根因 |
| 起不来但没日志 | `docker inspect -f '{{.State}}'` | `Error` 字段会写镜像缺失、挂载路径非法等 |
| 端口不通 | `docker inspect -f '{{json .NetworkSettings.Ports}}'` | 映射是否存在；再 `ss -lntp` 看宿主 |
| 容器间连不上 | `docker network inspect` | 两个容器是否在同一网络；用容器名而不是 localhost |
| 磁盘满 | `docker system df` | 日志或悬空镜像堆积，见第 11 篇 |
| 数据丢了 | `docker volume ls` / `inspect` 的 Mounts | 用了 bind 还是 volume；有没有误 prune |

固定四连：**`docker ps -a` → `docker logs --tail 100` → `docker inspect` 的 State → `docker stats --no-stream`**。四步之内，绝大多数容器问题的性质就能定性。

## 动手任务

1. 手动创建 `daydayup_net` 与 `daydayup-db`（用本篇第 3 节的完整命令），然后用 `docker ps`、`docker logs`、`docker inspect -f '{{json .Mounts}}'` 各验证一次。
2. 进容器执行一次 SQL：`docker exec -it daydayup-db psql -U daydayup -d daydayup -c 'select version();'`，再退出，确认 `docker ps` 里容器**仍在运行**（这是理解 exec 语义的关键）。
3. 故意做三件坏事并观察报错原文，抄进笔记：重复 `run` 同名容器；把端口映射成 `5432:5432` 但本机已装 postgres；`docker run -d alpine echo hi` 然后 `docker ps -a`。
4. 停掉容器 `docker stop daydayup-db`，删除它 `docker rm`，再重新 `run` 一次同样的命令，确认数据库里的数据还在——这一步做完，你就真正理解了「数据在卷里，不在容器里」。
5. 用 `docker update --memory 256m daydayup-web` 把内存压到明显不足，制造一次 OOMKilled，用 `docker inspect -f '{{.State.OOMKilled}}'` 证实它。

参考：[Docker 官方 run 文档](https://docs.docker.com/reference/cli/docker/container/run/)、[Dockerfile 最佳实践](https://docs.docker.com/build/building/best-practices/)、[Play with Docker 交互教程](https://labs.play-with-docker.com/)

下一篇：[Dockerfile、数据卷与端口映射](/backend-ops/08-dockerfile-and-volumes)。
