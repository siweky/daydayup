---
title: "后端与运维学习路线：从不敢登服务器到独立排障"
description: "面向零基础前端工程师的六阶段后端与运维路线，含统一实验环境、阶段目标、验收标准与常见误区"
category: "backend-ops"
date: "2026-12-07"
---

## 先校准目标：你要成为「能自己收尾的人」

这个模块不是要把你培养成 SRE 或后端架构师。目标非常具体——**做完一个项目之后，你能自己把它放到服务器上、让别人访问、挂了之后自己能在半小时内定位原因**。

对前端工程师来说，这中间隔着的通常不是智商问题，而是三件事：

1. **不敢敲命令**：面对黑底白字的终端，怕一行 `rm` 把服务器删了。
2. **不知道信息在哪**：服务起不来，不知道先看日志还是先看端口。
3. **概念是二手的**：听过「反向代理」「容器」「数据卷」，但说不出它们各自解决了什么问题。

本模块按这三点组织：每篇都是「这是什么 → 为什么需要 → 怎么做 → 出问题先看哪里」，所有命令逐参数注释，所有报错都给了它长什么样、以及真实含义。

## 你已经有的优势

别把后端当成全新领域。下面这些你已经会了，只是换了名字：

| 你已经会的 | 后端/运维里的对应物 |
|---|---|
| 浏览器 Network 面板看请求 | 服务器上用 `curl` / Nginx access log 看同一条请求 |
| `npm run dev` 起本地服务 | 服务器上 `docker compose up -d` 起同一套服务 |
| `.env` 区分本地/生产变量 | 服务器上的 `.env` 与容器环境变量注入 |
| 端口冲突时换端口 | `ss -lntp` 找出谁占了 3000 |
| 前端报错看 Console | 服务端报错看 `/var/log/nginx/error.log` 和 `docker logs` |
| CI 构建产物 | 发布版本目录 / Docker 镜像 tag |

**结论**：不需要先学一门新语言，也不需要先啃《计算机网络》。用你现有的项目当靶子，边部署边补概念，效率最高。

## 统一实验环境（全系列共用）

为了避免「上一篇文章容器叫 A，下一篇叫 B」，整个模块共用下面这一套环境。**你不需要真买服务器**——用 WSL2、本地 Docker Desktop，或任意一台 2 核 2G 的学生机都能跟完全程。

| 项 | 值 | 说明 |
|---|---|---|
| 操作系统 | Ubuntu 22.04 LTS | Debian 系命令通用（apt） |
| 公网 IP | `203.0.113.10` | 文档保留地址，实操时换成你自己的 |
| 域名 | `notes.example.com` | 解析到上面这个 IP |
| 登录用户 | `deploy` | 普通用户 + `sudo`，不用 root 直接登录 |
| SSH 端口 | `22` | 加固后可改成 `2222` |
| 项目根目录 | `/srv/daydayup` | 全系列所有路径都从这里开始 |
| 静态站点目录 | `/srv/daydayup/releases/20261207-1530` | 每次发布一个时间戳目录 |
| 当前生效版本 | `/srv/daydayup/current` | 软链接，指向上面的时间戳目录 |
| compose 文件 | `/srv/daydayup/docker-compose.yml` | 编排四个服务 |
| 环境变量文件 | `/srv/daydayup/.env` | 权限 `600`，属主 `deploy` |
| Nginx 站点配置 | `/etc/nginx/sites-available/daydayup` | 软链到 `sites-enabled/daydayup` |
| Nginx 日志 | `/var/log/nginx/access.log`、`error.log` | 站点级单独日志见第 06 篇 |
| Docker 网络 | `daydayup_net` | bridge 网络，四个容器都在里面 |

四个容器，贯穿全系列：

| 容器名 | 镜像 | 容器内端口 | 宿主机暴露 | 用途 |
|---|---|---|---|---|
| `daydayup-web` | `ghcr.io/siweky/daydayup-web:1.4.2` | 3000 | `127.0.0.1:3000` | 本站 SSR 版（Nitro） |
| `daydayup-api` | `ghcr.io/siweky/daydayup-api:1.4.2` | 8080 | `127.0.0.1:8080` | FastAPI 接口服务 |
| `daydayup-db` | `postgres:16-alpine` | 5432 | 不暴露 | 数据库 |
| `daydayup-redis` | `redis:7-alpine` | 6379 | 不暴露 | 缓存与会话 |

> 两个关键约定：**只有 Nginx 监听对外的 80/443**；`web` 和 `api` 只绑 `127.0.0.1`（本机回环），`db` 和 `redis` 完全不映射端口，靠容器网络名互访。这条约定会在第 03、05、07、09 篇反复出现，记牢它能省掉一大半「为什么外网能直连我数据库」的事故。

## 六阶段路线（按每周 6–8 小时估算）

| 阶段 | 周期 | 主题 | 核心产出 | 验收标准 |
|---|---|---|---|---|
| 01 敢上服务器 | 第 1–2 周 | SSH、目录结构、文件与权限、进程与端口 | 一台能密钥登录、有 `deploy` 用户的机器 | 不开教程能完成：登录、建目录、改权限、查端口占用 |
| 02 看懂请求链路 | 第 3 周 | DNS、端口、正/反向代理、HTTP 全链路 | 一张手绘的「浏览器到容器」链路图 | 能解释输入域名后每一步发生了什么、失败会在哪一步 |
| 03 拿下 Nginx | 第 4–5 周 | 安装、配置结构、静态站点、反向代理、日志 | 域名可访问 + HTTPS + `/api/` 转发 | 能用 `nginx -t` 自查配置；能说清 502 和 504 的区别 |
| 04 拿下 Docker | 第 6–8 周 | 镜像/容器、常用命令、Dockerfile、数据卷 | 把本站打包成镜像并跑起来 | 容器崩溃时知道看 `logs` 还是 `inspect`；数据不随容器删除丢失 |
| 05 编排与上线 | 第 9–10 周 | docker-compose、环境变量、依赖、部署链路 | 一条 `up -d` 起四个服务 + 可回滚发布 | 能独立完成一次发布并在 5 分钟内回滚 |
| 06 会排障 | 持续 | 日志分级、检索、故障定位顺序 | 自己的排障清单 + 速查表 | 面对「网站打不开」能说出前 5 条要执行的命令 |

> 周期不是硬指标。判断能不能进下一阶段的标准只有一个：**上一阶段的产出是不是真的在你自己机器上跑通了**。看十遍视频和亲手敲一遍的差距，在服务器断电的那一刻才会体现出来。

## 阶段 01：敢上服务器（第 1–2 周）

**学什么**：SSH 密钥认证原理、`~/.ssh/config`、Linux 目录约定（为什么程序放 `/srv` 而不是 `/root`）、`ls -l` 那一串 `drwxr-xr-x`、`chmod`/`chown`、`ps`/`top`、`ss`/`lsof`。

**做什么**：买一台最低配的机器（或用 WSL2），建 `deploy` 用户，禁用 root 密码登录，把本站构建产物手动传上去，用 `python3 -m http.server` 临时对外看一眼。

**验收**：

- 能解释「为什么密码登录要换成密钥登录」，而不只是照抄教程
- 敲 `chmod` 之前能说出 `755` 和 `644` 分别给谁看
- 服务起不来时，第一反应是 `ss -lntp | grep 3000` 而不是重启机器

正文见 [服务器与 Linux 基础](/backend-ops/02-linux-basics)。

## 阶段 02：看懂请求链路（第 3 周）

**学什么**：DNS 解析的层级与缓存、TCP 端口与「占用」、正向代理 vs 反向代理、一次 HTTP 请求从浏览器到容器再回来的完整路径。

**做什么**：用 `dig` / `nslookup` 查自己域名的解析链路；用 `curl -v` 分别打本机、Nginx、上游服务，对比三次的差异；把链路图画出来贴在显示器边上。

**验收**：

- 能用一句话说清「正向代理替客户端说话，反向代理替服务端说话」
- 知道 `ERR_CONNECTION_REFUSED` 和 `ERR_TIMED_OUT` 是不同的病
- 明白「域名能 ping 通但网站打不开」通常是端口/防火墙/服务没起，而不是 DNS 问题

正文见 [网络基础常识](/backend-ops/03-network-basics)。

## 阶段 03：拿下 Nginx（第 4–5 周）

**学什么**：主配置与 `conf.d` / `sites-available` 的组织方式、`server` / `location` 匹配优先级、静态托管的 `root` 与 `alias`、`proxy_pass` 与 `X-Forwarded-For`、日志格式定制。

**做什么**：把阶段 01 的临时服务换成 Nginx 托管；给域名加上 HTTPS；再把 `/api/` 反代到 `127.0.0.1:8080`。故意制造一次 502 和一次 404，然后修好它。

**验收**：

- 改配置后能条件反射先跑 `nginx -t`
- 看到 `location` 能判断它匹配什么、会不会被上面那条抢走
- 502 时知道去看 Nginx error log 里的 `connect() failed`，而不是去翻前端代码

正文见 [Nginx 安装与配置结构](/backend-ops/04-nginx-setup)、[静态站点与反向代理](/backend-ops/05-nginx-static-and-proxy)、[Nginx 日志与 502/504/404 排查](/backend-ops/06-nginx-logs-and-errors)。

## 阶段 04：拿下 Docker（第 6–8 周）

**学什么**：镜像 vs 容器（安装包 vs 运行中的进程）、分层与缓存、`run` / `ps` / `logs` / `exec` / `cp` / `inspect` / `stats`、Dockerfile 多阶段构建、数据卷与 bind mount、端口映射的四个方向。

**做什么**：给本站写一个多阶段 `Dockerfile`，构建出 `daydayup-web:1.4.2`，跑起来并确认 `docker rm` 后数据卷还在。

**验收**：

- 容器起不来时知道先看 `docker logs`，再用 `docker exec` 进去手动跑命令
- 能说清 `-p 127.0.0.1:3000:3000` 三个数字各是什么
- 数据库容器被删后数据没丢（因为用了 volume）

正文见 [Docker 核心概念与常用命令](/backend-ops/07-docker-commands)、[Dockerfile、数据卷与端口映射](/backend-ops/08-dockerfile-and-volumes)。

## 阶段 05：编排与上线（第 9–10 周）

**学什么**：`docker-compose.yml` 的字段结构、`depends_on` 与 `healthcheck` 的真实语义、环境变量注入优先级、`--profile`、镜像构建与推送、发布目录与软链回滚。

**做什么**：把四个服务写进 `docker-compose.yml`，一次 `up -d` 起全栈；再写一个 `deploy.sh`，实现「构建 → 推送 → 服务器拉取 → 切软链 → 健康检查 → 失败回滚」。

**验收**：

- 知道 `depends_on` 不等于「等数据库就绪」，并用 `healthcheck` 修正
- 改 `.env` 后知道必须 `up -d` 重建容器才会生效
- 线上出问题，能在 5 分钟内把软链或镜像 tag 切回上一个版本

正文见 [docker-compose 多服务编排](/backend-ops/09-docker-compose)、[部署实战：从本地构建到上线与回滚](/backend-ops/10-deploy-in-practice)。

## 阶段 06：会排障（持续）

**学什么**：日志级别（DEBUG/INFO/WARN/ERROR/FATAL）、`tail -f` 与 `grep` 组合、`journalctl` 的时间与单位过滤、容器日志轮转、`curl` 分段定位、故障排查的顺序思维。

**做什么**：给自己写一份「网站打不开时的前十条命令」清单，并制造三个故障（服务没起 / 端口不通 / 磁盘写满）各排一次。

**验收**：

- 排查有固定顺序：先看自己能不能访问 → 再看 Nginx → 再看上游进程 → 再看数据库
- 会用 `df -h` 和 `free -m`，因为「服务挂了」有一半原因是磁盘满了
- 修完之后会补一句记录：现象、根因、修法，下次直接查自己的清单

正文见 [日志与故障排查](/backend-ops/11-logging-and-troubleshooting)、[常用运维速查表](/backend-ops/12-cheatsheet)。

## 本模块阅读顺序

```text
01 路线总览
   ↓
02 Linux 基础 → 03 网络常识
   ↓
04 Nginx 安装 → 05 Nginx 代理 → 06 Nginx 日志与排错
   ↓
07 Docker 命令 → 08 Dockerfile 与卷 → 09 docker-compose
   ↓
10 部署实战与回滚 → 11 日志与故障排查 → 12 速查表
```

01–03 是地基，别跳。04–06 和 07–09 内部有依赖，但这两组之间谁先谁后无所谓——不过按 Nginx → Docker 的顺序学，正好对应「先有对外入口，再有内部服务」的真实上线顺序。

## 五个常见误区

1. **一上来就学 K8s**——你现在的规模是「一台服务器 + 四个容器」。K8s 解决的是几十台机器的编排问题，提前学只会增加挫败感。先精通 Docker 和 compose。
2. **用 root 直接登录并一路 `chmod 777`**——权限问题应该精确到「谁需要什么」，`777` 是把门拆了。
3. **只跟命令不记原理**——`docker run -p 3000:3000` 抄十遍，端口方向搞反时依然会懵。每个参数注释清楚、自己改一次数字，才算学会。
4. **不敢在生产机上敲命令，于是只在本地练**——本地永远是顺风顺水。真机上的防火墙、权限、磁盘、时区差异才是学习的主体。买台最便宜的机器，或者开 WSL2。
5. **出了问题就重启**——重启会抹掉现场。至少先把 `docker logs --tail 100` 和 `tail -50 /var/log/nginx/error.log` 的输出复制下来，再动手重启。

## 与其他模块的关系

- 本站就是本模块的练习对象：`nuxi generate` 出静态产物、`node .output/server/index.mjs` 起 SSR 服务，两种部署方式都会用到。
- 服务端框架细节见 [Nitro 部署与零配置预设](/nitro/06-deploy)。
- 后端语言路线见 [Python Web 开发入门](/python/06-web-development)（本模块的 `daydayup-api` 就是一个 FastAPI 服务）。
- 浏览器侧的请求与缓存见 [浏览器渲染与网络基础](/notes/browser-and-network)。

## 动手任务

1. 准备一台 Ubuntu 22.04 机器（云主机 / WSL2 / Docker Desktop 均可），创建 `deploy` 用户并配好 SSH 密钥登录。
2. 建出统一环境里的目录骨架：`/srv/daydayup/releases` 与空文件 `/srv/daydayup/docker-compose.yml`，把属主改成 `deploy`。
3. 在纸上或 Markdown 里画出「浏览器 → DNS → Nginx → web 容器 → api 容器 → 数据库」的链路图，标出每一跳的端口号。
4. 给自己定一个四周计划，把上面六个阶段的验收标准逐条抄进日历，每条完成后在本文对应位置补一句你的实际踩坑记录。

参考：[Nuxt 官方部署文档](https://nuxt.com/docs/getting-started/deployment)、[Docker 官方 Get Started](https://docs.docker.com/get-started/)、[Nginx Beginner's Guide](https://nginx.org/en/docs/beginners_guide.html)、[DigitalOcean 教程社区](https://www.digitalocean.com/community/tutorial_series)
