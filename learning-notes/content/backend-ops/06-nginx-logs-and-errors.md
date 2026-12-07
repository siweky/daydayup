---
title: "Nginx 日志解读与 502/504/404 排查"
description: "逐字段读懂 access.log 与 error.log，自定义日志格式与轮转，并用一套固定流程定位 502、504、404、403、413 等常见故障"
category: "backend-ops"
date: "2026-12-07"
---

## 一、日志在哪，怎么确定真的在写

```text
/var/log/nginx/access.log      全局访问日志（每个请求一行）
/var/log/nginx/error.log       全局错误日志
/var/log/nginx/daydayup.*.log  第 05 篇为站点单独配置的日志
```

```bash
sudo ls -lh /var/log/nginx/       # 看有没有文件、多大、最后修改时间
sudo tail -3 /var/log/nginx/access.log
# 如果 tail 一直没输出，先用 curl 打一次请求。还没有，说明这个 location 配了 access_log off
sudo nginx -T | grep -n 'access_log\|error_log'
```

> `log file is empty` 的另一个常见原因：`systemctl reload` 之后，Nginx worker 仍持有旧的 inode（日志轮转的间隙）。这不是故障，`sudo systemctl restart nginx` 就会重新打开文件。

## 二、逐字段读懂一行 access log

默认是 `combined` 格式，`/etc/nginx/nginx.conf` 里能看到它的定义：

```nginx
log_format combined '$remote_addr - $remote_user [$time_local] '
                    '"$request" $status $body_bytes_sent '
                    '"$http_referer" "$http_user_agent"';
```

一行真实日志：

```text
203.0.113.55 - - [07/Dec/2026:16:42:07 +0800] "GET /daydayup/_nuxt/entry.abcd1234.js HTTP/2.0" 200 18234 "https://notes.example.com/daydayup/" "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0" rt=0.003
```

| 字段 | 值 | 说明 |
|---|---|---|
| `$remote_addr` | `203.0.113.55` | **直连者 IP**。有 Nginx 反代/CDN 时这是上一跳，不一定是用户真实 IP |
| `$remote_user` | `-` | Basic 认证用户名，没认证就是 `-` |
| `[$time_local]` | `[07/Dec/2026:16:42:07 +0800]` | 服务器本地时间，时区错会让日志对不上事件 |
| `"$request"` | `"GET /daydayup/... HTTP/2.0"` | 方法 + 路径 + 协议 |
| `$status` | `200` | 状态码——排障最重要的字段 |
| `$body_bytes_sent` | `18234` | 响应体字节数（不含头）。`0` 说明只有头没有内容 |
| `"$http_referer"` | `"https://..."` | 来源页，用于判断资源是从哪个页面请求的 |
| `"$http_user_agent"` | `"Mozilla/5.0 ..."` | 客户端标识，可用来区分爬虫/小程序/浏览器 |

### 加一个自定义格式，把「慢」和「上游」暴露出来

排 502/504 时，`combined` 缺了三样最关键的信息：后端处理耗时、上游返回的状态、上游是谁。加上：

```nginx
# 写在 http 块里
log_format ops '$remote_addr [$time_local] "$request" $status '
               'upstream=$upstream_status rt=$request_time urt=$upstream_response_time '
               'bytes=$body_bytes_sent ref="$http_referer" ua="$http_user_agent"';

# 站点里启用
access_log /var/log/nginx/daydayup.access.log ops;
```

| 变量 | 含义 | 怎么用 |
|---|---|---|
| `$request_time` | Nginx 收到请求 → 发完响应的总耗时（秒） | 用户感知的慢 |
| `$upstream_response_time` | 连接上游 → 上游回完数据的耗时，多次重试会是 `0.001, 0.002, 1.203` 这种逗号串 | **区分「后端慢」还是「网络/渲染慢」** |
| `$upstream_status` | 上游返回的状态码，`-` 表示压根没连上 | 502 时它是 `-`；504 时它常常是 `504` 或空 |

看到 `upstream=-` → 连接阶段就失败（端口没监听/地址错）；`upstream=502` → 连上了但对方异常断开；`urt` 很大而 `rt≈urt` → 后端慢，不是 Nginx 的锅。

### 三条最常用的日志统计

```bash
# 1. 最近 1 万次请求里，状态码分布
sudo tail -10000 /var/log/nginx/daydayup.access.log \
  | awk '{print $9}' | sort | uniq -c | sort -rn
#   awk '{print $9}' 取第 9 列（combined 格式里正好是 status；自定义格式列数变了要先核一下）
#   输出：   8231 200 /    940 404 /     61 502 ...

# 2. 谁在打我的接口最多
sudo tail -10000 /var/log/nginx/daydayup.access.log | awk '{print $1}' | sort | uniq -c | sort -rn | head

# 3. 找出最慢的 10 个请求（配合上面的 ops 格式）
sudo grep -o 'rt=[0-9.]*' /var/log/nginx/daydayup.access.log | sort -t= -k2 -rn | head
#   sort -t= -k2 以 = 分隔取第二段做数值倒序
```

## 三、error.log 与日志级别

```bash
sudo tail -f /var/log/nginx/daydayup.error.log
```

错误行长这样，**时间是排障锚点**：

```text
2026/12/07 16:42:07 [error] 902#0: *158 connect() failed (111: Connection refused) while connecting to upstream,
client: 203.0.113.55, server: notes.example.com, request: "GET /api/stats HTTP/2.0",
upstream: "http://127.0.0.1:8080/api/stats", host: "notes.example.com", referrer: "https://notes.example.com/daydayup/"
```

| 段 | 含义 |
|---|---|
| `[error]` | 级别：`debug` < `info` < `notice` < `warn` < `error` < `crit` < `alert` < `emerg` |
| `902#0: *158` | 进程 ID#线程：请求连接 ID，用于把同一请求的多行日志串起来 |
| `connect() failed (111: ...)` | 真正的失败原因，`111` = ECONNREFUSED，`110` = ETIMEDOUT，`113` = EHOSTUNREACH |
| `while connecting to upstream` | 失败发生在哪个阶段（连接 / 发送请求 / 读响应头） |
| `upstream: "..."` | **Nginx 认为上游在哪**，端口错、斜杠错都直接暴露在这里 |

级别在 `error_log ... warn;` 里指定，表示「记 warn 及以上」。排障时临时提到 `info`，**别长期开 debug**——一开就刷屏，日志迅速膨胀。

### 日志轮转（避免磁盘被自己写满）

```bash
cat /etc/logrotate.d/nginx
# /var/log/nginx/*.log {
#         daily
#         missingok
#         rotate 14          # 保留 14 天，压缩后归档为 access.log.1.gz
#         compress delaycompress
#         notifempty
#         sharedscripts
#         postrotate
#             [ -f /var/run/nginx.pid ] && kill -USR2 $(cat /var/run/nginx.pid)
#         endscript
# }
sudo logrotate -d /etc/logrotate.d/nginx   # -d 演练（debug），只打印会做什么，不真做
sudo logrotate -f /etc/logrotate.d/nginx   # -f 强制执行一次
```

## 四、五个状态码的排查剧本

### 404：找不到

先分清是谁返回的 404——Nginx 自己，还是上游：

```bash
curl -sI https://notes.example.com/api/health
# content-type: text/html  + server: nginx        → Nginx 返回的，说明路径没匹配到任何 location 或静态文件不存在
# content-type: application/json                  → 上游返回的，说明转发成功、是后端路由里没有这个路径
```

- **Nginx 的 404**：error.log 里会有一行 `open() "/srv/daydayup/current/daydayup/xxx" failed (2: No such file or directory)`，它给出的绝对路径就是答案——把 `root`/`alias`/`location` 三段拼一遍，看少的是哪一层。
- **上游的 404**：多半是 `proxy_pass` 尾部斜杠问题（第 05 篇）或后端路由前缀与转发规则不一致。
- 静态站刷新子页面 404：缺 `try_files $uri $uri/ /daydayup/index.html;`。

### 403：拒绝访问

```bash
namei -l /srv/daydayup/current/daydayup/index.html   # 逐级权限，找缺 x 的那一级
sudo -u www-data head -c 1 /srv/daydayup/current/daydayup/index.html
error_log 里会写：directory index of "/srv/daydayup/current/daydayup/" is forbidden
```

`directory index ... is forbidden` = 目录里没有 `index.html` 且 `autoindex` 关闭（默认关闭，这是对的）。加 `index index.html;` 或把文件放对位置，**不要开 autoindex**，那等于把目录结构公开。

### 502 Bad Gateway：连上了，但上游没给出有效响应

```bash
sudo grep -E '\[error\]' /var/log/nginx/daydayup.error.log | tail -20
```

| error.log 关键字 | 含义 | 处理 |
|---|---|---|
| `connect() failed (111: Connection refused)` | 上游端口没人监听 | `docker ps` / `ss -lntp` 确认 `127.0.0.1:8080` 在不在 |
| `connect() failed (113: No route to host)` | 地址写错或防火墙拦本机回环外的地址 | 核对 upstream 的 IP/端口 |
| `upstream prematurely closed connection` | 后端在处理中崩溃/被 OOM 杀掉 | `docker inspect daydayup-api \| grep -i oom`、`dmesg \| grep -i kill` |
| `no live upstreams while connecting to upstream` | upstream 里所有 server 都被标记为失败 | `curl -v http://127.0.0.1:8080/` 手动确认后端 |
| `SSL_do_handshake() failed` | `proxy_pass https://` 到上游但对方不是 HTTPS | 上游用 HTTP 就去掉 `https://` |
| `MIME type decoding error` / `worker_process_verify_checksum` | 配置里的字符编码问题 | 检查是否有中文标点写进了配置 |

固定顺序：**看 error.log 拿到 upstream 地址 → `curl -v` 那个地址 → 后端没响应就 `docker logs`**。502 时 Nginx 是清白的，它只是在告诉你「我打不通后面」。

### 504 Gateway Timeout：上游连上了但迟迟不答

```text
2026/12/07 17:02:11 [error] 902#0: *203 upstream timed out (110: Connection timed out)
while reading response header from upstream, ... upstream: "http://127.0.0.1:8080/api/export"
```

`while reading response header` 说明**连接是成功的**，是后端算太久。502 与 504 的本质区别就这一句：502 = 连不上/对方异常断开；504 = 连上了但超时。

处理：

```nginx
proxy_read_timeout 300s;   # 只在确实是长任务时调大，别当成万能药
```

同时必须回头看后端：是不是有慢查询（`daydayup-db` 的 `pg_stat_activity`）、有没有死等外部接口。调大超时只是让用户多等 5 分钟，不是修好了。

### 413 / 499 / 503 快速判断

- **413 Request Entity Too Large** → `client_max_body_size` 太小。
- **499 client closed request**（只有 access log 有）→ 客户端主动断开，通常是前端超时或用户关页面。大量 499 意味着后端响应太慢，前端已经放弃了。
- **503 Service Temporarily Unavailable** → `limit_req` 触发、或后端明确返回 503、或 `location` 里写了 `return 503`（维护模式常用）。

## 五、把状态码和耗时画成一条时间线

线上「偶尔打不开」最难抓。临时给日志加上上游耗时后，用一行命令抓出所有慢请求：

```bash
sudo awk '$0 ~ /urt=/ { for(i=1;i<=NF;i++) if($i ~ /^urt=/) { split($i,a,"="); if(a[2]+0>1) print } }' \
  /var/log/nginx/daydayup.access.log | tail -20
# 逐行找形如 urt=2.31 的字段，数值大于 1 秒才打印
```

如果慢请求集中在 `/api/export`，问题在后端；如果集中在某些客户 IP，是网络；如果全天均匀分布且都在 60s 整出现，那是超时配置而不是真的慢。

## 六、出问题先看哪里（本篇清单）

1. `curl -sI <url>` 拿到确切状态码，别凭浏览器弹窗印象。
2. `sudo tail -50 /var/log/nginx/daydayup.error.log`，找与请求时间对齐的那一行。
3. 抄下 error 行里的 `upstream: "http://..."`，直接 `curl -v` 它。
4. 上游通 → 看上游自己的日志（`docker logs daydayup-api`）；上游不通 → 看进程与端口（`docker ps` / `ss -lntp`）。
5. 修复后重跑第 1 步，并回头确认 access log 里同一路径重新出现 200。

## 动手任务

1. 把本篇第二节那段 `log_format ops` 定义到 `/etc/nginx/nginx.conf` 的 `http {}` 块里，再把第 05 篇站点配置中的 `access_log ... combined` 改成 `ops`，`nginx -t && systemctl reload nginx` 后访问首页与 `/api/health`，抄下一行真实日志并逐字段解释。
2. 停掉后端容器 `docker stop daydayup-api`，访问 `/api/health`，把 error.log 里新增的那一行完整摘录下来，标注其中的 errno（111/110/113）与阶段（connecting / reading response header）。
3. 用 `awk` 统计最近 5000 行日志的状态码分布，并找出请求次数最多的 5 个 IP。
4. 制造一次 504：在 `daydayup-api` 里加一个 `sleep 70` 的接口并请求它，观察日志与浏览器表现的差异；然后把 `proxy_read_timeout` 调成 `5s` 再看一次，理解「超时值决定用户多久看到错误页」。

参考：[Nginx 日志变量文档](https://nginx.org/en/docs/http/ngx_http_log_module.html)、[Nginx 错误级别](https://nginx.org/en/docs/ngx_core_module.html#error_log)、[logrotate 手册](https://man7.org/linux/man-pages/man8/logrotate.8.html)

下一篇进入容器世界：[Docker 核心概念与常用命令](/backend-ops/07-docker-commands)。
