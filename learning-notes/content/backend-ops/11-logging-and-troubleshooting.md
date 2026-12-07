---
title: "日志与故障排查：tail、grep、journalctl 与一套固定的排障顺序"
description: "搞懂日志分级与各自的落点，掌握 tail/grep/journalctl/docker logs 的组合用法，并按八个典型故障给出可复用的排查顺序与检查清单"
category: "backend-ops"
date: "2026-12-07"
---

## 一、日志分级：为什么有人写 ERROR 你却找不到

几乎所有语言的日志库都用同一套等级（源自 syslog）：

| 级别 | 数字 | 用途 | 你什么时候该看它 |
|---|---|---|---|
| DEBUG | 7 | 开发期细节：入参、分支、耗时 | 生产默认关闭，复现问题时临时打开 |
| INFO | 6 | 正常事件：启动了、监听了、订单创建了 | 确认「服务确实动过」 |
| NOTICE | 5 | 值得注意但不算异常 | 少用 |
| WARN | 4 | 还能跑，但不对劲：重试了、降级了、磁盘 80% | **排障时最有价值的信号**，故障前通常先出现 WARN |
| ERROR | 3 | 某次操作失败了 | 定位直接原因 |
| CRIT/FATAL | 2/1 | 服务无法继续，即将退出 | 崩溃现场 |
| PANIC/EMERG | 0 | 系统级不可用 | 立刻叫人 |

设置 `error_log ... warn;` 或 `LOG_LEVEL=info` 的含义是「**记这个级别及以上**」。所以生产常见配置是 `warn`：只留下 WARN/ERROR/CRIT，避免 INFO 把磁盘写满。

> 一条经验：查「服务为什么挂了」看 ERROR；查「为什么今天变慢了」看 WARN；查「刚才那个请求到底怎么走的」才需要 DEBUG。**别一上来就把级别调到 debug**——先想清楚你要的是哪一类信息。

## 二、日志都在哪（本模块统一环境）

| 来源 | 位置 | 看它干什么 |
|---|---|---|
| Nginx 访问 | `/var/log/nginx/daydayup.access.log` | 请求到没到、状态码、耗时 |
| Nginx 错误 | `/var/log/nginx/daydayup.error.log` | 502/504/404 的真实原因 |
| 容器输出 | `docker logs <name>`（实体在 `/var/lib/docker/containers/<id>/*-json.log`） | 应用自己的报错栈 |
| systemd 服务 | `journalctl -u <服务名>` | Nginx/Docker/自管服务的启停与崩溃记录 |
| 内核 | `journalctl -k`、`dmesg` | OOM Killer、磁盘错误、网络丢包 |
| 认证 | `/var/log/auth.log` | 谁在爆破你的 SSH |
| 任务计划 | `/var/log/syslog`（含 cron）、`journalctl -u cron` | 定时备份有没有真的跑 |
| 应用自写日志 | 容器内路径或挂载卷，取决于框架 | 业务日志（本站不存在，Nuxt 默认打到 stdout） |

**记住一条原则**：容器化之后，应用的日志应该写到 stdout/stderr，让 Docker 收集。自己在容器里写 `app.log` 是反模式——容器一删文件就没了，而且 `kubectl logs`/`docker logs` 都看不到。

## 三、tail：看新增内容

```bash
tail -n 100 -f /var/log/nginx/daydayup.access.log
#   -n 100  先打印最后 100 行再开始跟踪（不写默认 10 行）
#   -f      follow，持续输出新增内容。Ctrl+C 退出

tail -F /var/log/nginx/error.log
#   -F = --follow=name --retry：跟踪「文件名」而不是「文件描述符」
#   差别在日志轮转时体现：logrotate 把 error.log 改名成 error.log.1 并新建 error.log 后，
#   -f 会一直读那个已改名的旧文件（看起来卡住不动），-F 会重新找到新文件。
#   要长时间挂着看日志，永远用 -F。
```

```bash
# 只看自己关心的那一行
tail -F /var/log/nginx/daydayup.access.log | grep --line-buffered ' 502 '
#   --line-buffered 强制每行立即输出，否则管道缓冲让你以为「没日志」
```

## 四、grep：在日志里捞东西

```bash
grep -n -i -E 'error|fatal|panic' /var/log/nginx/daydayup.error.log
#   -n 显示行号（后续要 sed -n '123p' 精读时很有用）
#   -i 忽略大小写
#   -E 启用扩展正则，才能写 a|b 而不必写成 'a\|b'

grep -C 5 'upstream timed out' /var/log/nginx/daydayup.error.log
#   -C 5 上下文各 5 行（= -A 5 -B 5）；单看报错行常常信息不够，前后才是现场

grep -r 'POSTGRES_PASSWORD' /srv/daydayup/ --include='*.yml' --exclude-dir=node_modules
#   -r 递归；写配置文档时用来检查密钥有没有误提交

grep -c ' 404 ' /var/log/nginx/daydayup.access.log     # 只数有多少行匹配
grep -v 'favicon.ico' access.log | less                # -v 反向匹配，排除噪音
zgrep -E ' 50[24] ' /var/log/nginx/daydayup.access.log.3.gz
#   zgrep 直接搜 gzip 压缩过的历史日志，不用先解压
```

### 三条最实用的日志分析组合

```bash
# 1. 按分钟统计错误数，看故障是从几点开始的
sudo grep ' 502 ' /var/log/nginx/daydayup.access.log | cut -d'[' -f2 | cut -d: -f1-3 | sort | uniq -c
#   cut -d'[' -f2 取出 07/Dec/2026:16:42:07  → 再取前 3 段 = 07/Dec/2026:16:42
#   输出形如 "  312 07/Dec/2026:16" 逐分钟，一眼看到突增点

# 2. 最慢的 URL 排行
sudo awk '{for(i=1;i<=NF;i++) if($i ~ /^rt=/) {split($i,a,"="); print a[2], $5}}' \
  /var/log/nginx/daydayup.access.log | sort -rn | head -10
#   找出 rt= 字段（第 06 篇自定义格式里加的），连同 $5（ops 格式里的请求路径）一起排序
#   注意列号取决于 log_format：combined 是 $7 为路径，ops 是 $5——数一遍自己的格式再写

# 3. 某个接口今天的调用次数与状态分布
sudo grep "$(date +%d/%b/%Y)" /var/log/nginx/daydayup.access.log \
  | grep '/api/export' | awk '{print $9}' | sort | uniq -c
```

## 五、journalctl：systemd 的统一日志入口

服务器上用 systemd 托管的东西（nginx、docker、ssh、你自己注册的服务）日志都在 journald 里，`journalctl` 是唯一入口。它的强大在于**可以按时间和单位过滤**，这是 `grep` 做不到的。

```bash
sudo journalctl -u nginx --since "10 min ago" --no-pager -n 100
#   -u nginx  只看这个 unit 的日志（服务名）
#   --since "10 min ago"  支持 "2026-12-07 16:00:00"、"today"、"1 hour ago"、"-2d"
#   --until "16:45:00"    配合 since 框定区间
#   --no-pager            不进入分页器，方便接管道
#   -n 100                最后 100 条

sudo journalctl -u docker -f            # 实时跟踪 docker 守护进程
sudo journalctl -b                      # -b 本次开机以来的全部日志（重启前发生了什么看不到）
sudo journalctl -b -1                   # 上一次开机的日志——「服务器莫名重启」时必查
sudo journalctl -k --since "-1h"        # -k 只看内核消息，OOM/磁盘错误在这里
sudo journalctl --since "2026-12-07" --until "2026-12-07 09:00" | grep -i 'killed process'
#   典型输出：Out of memory: Killed process 12345 (node) total-vm:1234568kB
#   → 你的服务不是「自己崩了」，是被内核杀了

sudo journalctl --disk-usage            # journald 当前占多少
sudo journalctl --vacuum-size=200M      # 只留 200MB，回收磁盘
```

### 自己注册一个 systemd 服务（第 10 篇 deploy 之外的另一种托管方式）

```ini
# 文件：/etc/systemd/system/daydayup-web.service
[Unit]
Description=daydayup Nuxt SSR
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=simple
User=deploy
WorkingDirectory=/srv/daydayup
ExecStart=/usr/bin/node /srv/daydayup/current/server/index.mjs
Environment=PORT=3000
EnvironmentFile=/srv/daydayup/.env
Restart=on-failure
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload     # 改过 .service 文件必跑，否则改动不生效
sudo systemctl enable --now daydayup-web
sudo systemctl status daydayup-web --no-pager
sudo journalctl -u daydayup-web -n 50 --no-pager
```

## 六、容器日志：三个必须知道的点

```bash
docker logs --tail 100 --timestamps daydayup-api       # 基础（第 07 篇讲过）
docker compose logs --since 5m --no-log-prefix api     # 多个服务里只要正文，方便再管道
docker logs daydayup-api 2>&1 | grep -B2 -A8 'Traceback'   # Python 栈要连上下文一起看

# 日志实体在哪、占多大
docker inspect -f '{{.LogPath}} {{.SizePath}}' daydayup-web 2>/dev/null \
  || docker inspect -f '{{.LogPath}}' daydayup-web
sudo du -sh $(docker inspect -f '{{.LogPath}}' daydayup-web)
```

**不设上限 = 迟早写满磁盘**。两种修法任选（compose 里写更整洁，见第 09 篇的 `x-defaults.logging`）：

```bash
docker update --log-opt max-size=10m --log-opt max-file=3 daydayup-web   # 只对新建容器完全生效
```

已经塞满磁盘时先止血：

```bash
sudo truncate -s 0 $(docker inspect -f '{{.LogPath}}' daydayup-web)
#   truncate 把文件截成 0 字节，比 rm 安全：删除正在被写的日志文件，空间不会释放
#   （进程还持有 inode，df 依然显示满），这是新手最容易做错的清理
```

## 七、八个典型故障的排查剧本

每个剧本给出**命令顺序**，按着敲就行。

### 剧本 1：网站打不开（信息最少，先做分流）

```bash
curl -sI --max-time 5 https://notes.example.com/daydayup/ ; echo "code=$?"
#   curl 退出码本身也是信息：6=域名解析失败 7=连不上 28=超时 35=TLS 握手失败 52=空响应
dig +short notes.example.com                    # ① 解析对不对
nc -vz 203.0.113.10 443                         # ② 端口通不通（不通→安全组/ufw/nginx 没监听）
sudo ss -lntp | grep -E ':80|:443'              # ③ nginx 在监听吗
sudo tail -30 /var/log/nginx/daydayup.error.log # ④ nginx 自己说了什么
sudo docker compose ps                          # ⑤ 上游活着吗
curl -sI http://127.0.0.1:3000/                 # ⑥ 本机直连上游
```

分流结论：② 不通 → 网络层，和你的代码无关；④ 有 upstream 报错 → 转 ⑤⑥；全通但浏览器不行 → 缓存/证书/前端资源，看剧本 6。

### 剧本 2：502 Bad Gateway

```bash
sudo grep "$(date +%Y/%m/%d)" /var/log/nginx/daydayup.error.log | tail -5
#   抄出 upstream 的地址，直接验：
curl -sv --max-time 3 http://127.0.0.1:8080/health
sudo docker compose ps api && sudo docker logs --tail 80 daydayup-api
sudo docker inspect -f '{{.State.ExitCode}} oom={{.State.OOMKilled}}' daydayup-api
```

111 refused → 进程没起；110 timeout → 进程起了但卡死；oom=true → 内存问题（剧本 5）；日志里有未捕获异常 → 修代码。

### 剧本 3：网站很慢

先分段，别凭感觉：

```bash
curl -sS -o /dev/null -w 'dns=%{time_namelookup} connect=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total}\n' \
  https://notes.example.com/daydayup/
sudo tail -200 /var/log/nginx/daydayup.access.log | grep -o 'rt=[0-9.]*' | sort -t= -k2 -rn | head
uptime && free -m && df -h /
docker stats --no-stream
```

`time_connect` 大 → 网络/带宽；`ttfb` 大而 `rt` 也大 → 后端慢（看 `urt=`）；`rt` 小而用户仍觉得慢 → 前端资源体积，回你的主场优化。load 高但 CPU 空闲 → 在等 IO 或锁。

### 剧本 4：磁盘写满

```bash
df -h
sudo du -xh --max-depth=1 / | sort -rh | head -15
sudo du -sh /var/log/* | sort -rh | head
sudo du -sh /var/lib/docker/*          # 常见元凶：overlay2 或 containers 下的日志
docker system df                       # 镜像/容器/卷/构建缓存各占多少
```

清理优先级：容器日志 `truncate` → `docker image prune -f`（只删悬空）→ `docker builder prune` → `journalctl --vacuum-size=200M` → 旧发布目录 `rm -rf /srv/daydayup/releases/2025*`。**永远不要**先动 `/var/lib/docker` 里的文件，除非你确切知道自己在做什么。

> 磁盘满的表现很欺骗性：应用报的不是「磁盘满」，而是 `500 Internal Server Error`、`could not write temp file`、Postgres 直接起不来、Docker 无法创建容器。所以任何异常，`df -h` 都是三秒钟的第一嫌疑检查。

### 剧本 5：服务反复重启 / OOM

```bash
docker ps -a --format '{{.Names}}\t{{.Status}}' | grep -i restart
sudo docker logs --tail 100 --timestamps daydayup-web
sudo journalctl -k --since "-30m" | grep -i -E 'oom|killed process'
free -m && swapon --show
docker inspect -f '{{json .HostConfig.Memory}} {{.State.OOMKilled}}' daydayup-web
```

137 退出码 + `oom=true` → 内存超限。缓解顺序：加 swap（`fallocate -l 1G /swapfile`）→ 调大 `deploy.resources.limits.memory` → 给 Node 设 `--max-old-space-size` → 修泄漏。

### 剧本 6：部署后页面没变化 / 部分用户看到旧版

```bash
readlink /srv/daydayup/current                        # 软链真的指对了吗
curl -sI https://notes.example.com/daydayup/ | grep -i cache-control
curl -s https://notes.example.com/daydayup/ | grep -o 'entry\.[a-z0-9]*\.js' | head -1
#   对比构建产物里的 hash，判断拿到的是新是旧
```

HTML 拿到旧内容 → 缓存头没关（第 05 篇）或有 CDN 没刷；hash 资源 404 → 新 HTML 引了新 hash 但资源没传全（rsync 时漏了目录）。

### 剧本 7：SSH 连不上

```bash
ssh -v deploy@203.0.113.10          # -v 从输出里能看到卡在哪一步
#   "Connecting to ... port 22" 超时 → 安全组/ufw/sshd 没起
#   "Permission denied (publickey)" → 密钥问题
sudo ss -lntp | grep :22
sudo systemctl status ssh
sudo tail -30 /var/log/auth.log      # 认证失败的详细原因都在这里
sudo journalctl -u ssh --since "-1h"
```

`auth.log` 里 `Authentication refused: bad ownership or modes for directory /home/deploy/.ssh` 是最高频原因：

```bash
sudo chown -R deploy:deploy /home/deploy/.ssh
sudo chmod 700 /home/deploy/.ssh && sudo chmod 600 /home/deploy/.ssh/authorized_keys
```

**把自己锁在门外时**：绝大多数云厂商控制台提供 VNC/串口登录，从那里改配置，不需要重装系统。

### 剧本 8：接口时好时坏 / 偶发超时

先排除「是不是只有一个实例有问题」，再看外部依赖：

```bash
grep -c 'upstream="http://127.0.0.1:8080"' /var/log/nginx/daydayup.access.log   # 命中量
docker exec daydayup-api python -c "import socket;print(socket.connect_ex(('daydayup-db',5432)))"
docker exec daydayup-db psql -U daydayup -d daydayup -c "select count(*) from pg_stat_activity;"
date && timedatectl        # 时区/时钟不对会让 token 校验、缓存、cron 全部诡异失效
```

偶发问题优先怀疑：连接池耗尽、超时值正好卡在边界、上游多实例有一台坏、时钟不同步、DNS 缓存过期。

## 八、监控什么（不用装 Prometheus 也能有底）

个人项目的最小集是三个 cron 脚本，成本半小时：

```bash
# 每天 03:10 备份数据库（cron 的时间字段：分 时 日 月 周）
sudo crontab -e
10 3 * * * docker exec daydayup-db pg_dump -U daydayup -Fc daydayup > /srv/daydayup/backups/db-$(date +\%F).dump
#   ⚠️ cron 里 % 是特殊字符，必须转义成 \%
0 4 * * 0 find /srv/daydayup/backups -mtime +14 -delete
*/5 * * * * curl -fsS --max-time 5 https://notes.example.com/api/health || echo "$(date +\%F\%T) DOWN" >> /srv/daydayup/health.log
#   每 5 分钟探一次，挂了就在本地记一行；配合 ufw 与 logrotate，够撑很久

sudo grep CRON /var/log/syslog | tail       # 确认 cron 真的执行了（脚本没跑是另一类高频故障）
```

## 九、故障记录模板（写给自己的下一个我）

排障做完不记录，下次还会重新踩。每次留一份，三个月后它就是你的私人知识库：

```markdown
## 2026-12-07 16:42 站内接口批量 502
- **现象**：/api/* 全 502，静态页面正常。用户反馈时间 16:35 起
- **影响**：约 20 分钟，管理后台不可用
- **定位过程**：
  1. `curl -sI https://.../daydayup/` → 200，说明 Nginx 本身活着
  2. `docker compose ps` → daydayup-api Restarting
  3. `docker logs --tail 100 daydayup-api` → `FATAL: password authentication failed`
  4. 16:30 曾改过 `.env` 但用了 `restart` 而不是 `up -d`，新旧密码不一致
- **根因**：改 .env 后未重建容器，环境变量未生效（第 09 篇第四节）
- **恢复**：`docker compose up -d api`
- **防复发**：上线清单加一条「改 .env 必须 up -d」；给 health check 加 502 告警
```

## 十、通用检查清单（可直接抄进你的笔记置顶）

1. 确认现象边界：什么时候开始、影响哪些 URL、是不是所有人还是只有你。
2. `df -h`、`free -m`、`uptime` —— 三十秒排除三成的「资源类」故障。
3. `curl -sI <url>` 拿准确状态码，别只信浏览器（它有缓存和插件干扰）。
4. `docker compose ps` / `systemctl status <svc>` —— 谁挂了。
5. Nginx error log 找对应时间的行，抄出 upstream 地址。
6. `docker logs --tail 100 --timestamps` 那个服务 —— 找 ERROR/WARN 与退出码。
7. `journalctl -k --since "-30m"` —— 有没有 OOM 或磁盘错误。
8. 手动 `curl` 上游，把「Nginx 到上游」这段单独证明一次。
9. 修完之后：验证 + 记录 + 想清楚怎么让它不再发生（加监控/加检查/改文档）。

**最重要的一条纪律**：动手修之前先把现场输出复制下来。`restart` 是排障里最昂贵的动作，因为它同时销毁证据。

## 动手任务

1. 用 `tail -f` 与 `tail -F` 同时挂两个终端，然后 `sudo logrotate -f /etc/logrotate.d/nginx` 强制轮转，观察哪个还在输出。
2. 把第 06 篇的 `ops` 日志格式启用后，写出三条命令：按分钟统计 5xx 数量、列出 rt 最大的 10 行、统计 `/api/` 的状态码分布。
3. 制造一次磁盘紧张：`fallocate -l 2G /tmp/bigfile`，跑一遍剧本 4 的排查流程，然后用 `journalctl --vacuum-size` 与 `docker system df` 收尾，删掉测试文件。
4. 制造一次 OOM：给 `daydayup-web` 设 `--memory 64m` 并访问 SSR 首页，用 `journalctl -k` 和 `docker inspect` 两条路径各确认一次它是被内核杀的。
5. 按第九节模板，给你现在这个项目写第一份故障记录（哪怕是「SSH 连不上」这种小问题），存进 `content/notes/` 里。

参考：[journalctl 手册](https://man7.org/linux/man-pages/man1/journalctl.1.html)、[Docker 日志驱动](https://docs.docker.com/engine/logging/drivers/json-file/)、[Google SRE Book 排障章节](https://sre.google/sre-book/effective-troubleshooting/)、[Syslog 级别](https://datatracker.ietf.org/doc/html/rfc5424#section-6.2.1)

最后把常用命令收进一张表：[常用运维速查表](/backend-ops/12-cheatsheet)。
