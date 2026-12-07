---
title: "网络基础常识：DNS、端口、代理与一次 HTTP 请求的完整链路"
description: "从零讲清域名如何变成 IP、端口意味着什么、正向代理与反向代理的区别，以及一次请求从浏览器走到容器再走回来的全过程"
category: "backend-ops"
date: "2026-12-07"
---

## 一、先建立一张地图

你在浏览器敲下 `https://notes.example.com/daydayup/`，然后页面出现了。这中间发生了七件事，本模块后面所有排障动作都挂在这张图上：

```text
① 浏览器   输入 URL
   ↓       「这个域名对应的 IP 是多少？」
② DNS      递归解析 → 拿到 203.0.113.10
   ↓       「我要连这台机器的哪个门？」
③ 防火墙   安全组 / ufw 决定 443 端口是否放行
   ↓
④ Nginx    唯一的对外大门（80 跳转 + 443 TLS 终止）
   ↓       「这个路径该交给谁？」
⑤ 上游     静态文件 /srv/daydayup/current  或  127.0.0.1:3000 的 daydayup-web
   ↓
⑥ 服务     daydayup-api（127.0.0.1:8080）→ daydayup-db（5432）
   ↓
⑦ 回程     HTML/JSON 沿原路返回，浏览器开始渲染
```

排障的本质就是**在这七步里找到断点**。每一段都有对应的工具：② 用 `dig`，③④ 用 `curl`/`nc`，⑤⑥ 用 `ss` 和上游日志。下面逐段讲。

## 二、DNS：域名怎么变成 IP

### 这是什么

IP 是机器的门牌号，域名是给人看的别名。DNS 就是那本「别名 → 门牌号」的分布式电话簿。

### 为什么要懂它

因为「网站打不开」里有一类根本不是你的服务出问题，而是解析指错了地方——改了 IP 但 DNS 还没生效、新域名证书签发失败、解析到了 CDN 而源站配置漏了。分不清这点，你会在自己的 Nginx 上白折腾一小时。

### 查询与解读

```bash
dig notes.example.com
# 无参时用系统默认 DNS；关键看答案段：
# ;; QUESTION SECTION:
# ;notes.example.com.      IN  A
# ;; ANSWER SECTION:
# notes.example.com.  600   IN  A   203.0.113.10
#                     ↑
#                TTL 600 秒 = 这条结果会被各级缓存 10 分钟
#                改了服务器 IP 后，最长要等一个 TTL 才全生效

dig notes.example.com A +short          # 只要 IP 一行，脚本里常用
dig +trace notes.example.com            # 从根域名服务器一路追下来，看解析在哪一级出问题
dig @1.1.1.1 notes.example.com          # 指定用 Cloudflare 的 DNS 查，用来对比是不是本地缓存脏了
nslookup notes.example.com               # 更老的命令，输出更简单，够用于快速看一眼

host -t CNAME notes.example.com         # 查别名记录
```

常见记录类型，够用就行：

| 类型 | 含义 | 例子 |
|---|---|---|
| A | 域名 → IPv4 | `notes.example.com → 203.0.113.10` |
| AAAA | 域名 → IPv6 | |
| CNAME | 域名 → 另一个域名（别名） | `www.example.com → notes.example.com` |
| MX | 邮件服务器 | |
| TXT | 任意文本，常用于域名/邮件验证 | `_acme-challenge` 证书校验 |

> 常见报错：
> - `** server can't find notes.example.com: NXDOMAIN` —— 这个域名从来没被注册或没配解析记录。不是你的服务器问题。
> - `connection timeout` 且 `dig @8.8.8.8` 也一样超时 —— 你的网络出不了 53 端口，或者 DNS 配置错了。
> - 解析出来的 IP 是旧服务器 —— 本机缓存没过期。Windows 执行 `ipconfig /flushdns`，macOS 执行 `sudo dscacheutil -flushcache; sudo killall -HUP mDNSResponder`。

### 临时绕过 DNS：hosts 文件

新域名还没解析、或想在上线前本地验收时，改本机 hosts：

```text
# Windows: C:\Windows\System32\drivers\etc\hosts
# Linux/macOS: /etc/hosts
203.0.113.10  notes.example.com
```

优先级高于 DNS。测完记得注释掉——**大量「我这边能打开别人打不开」的事故，根源是忘了删 hosts**。

## 三、端口：一台机器上的多扇门

### 这是什么

一个 IP 上可以跑无数个服务，靠端口区分。可以理解为：IP 是一栋楼，端口是房间号，进程是住在房间里的人。

### 你需要记住的号码

| 端口 | 服务 | 本模块中谁在用 |
|---|---|---|
| 22 | SSH | 你登录服务器 |
| 80 | HTTP | Nginx，只做跳转 |
| 443 | HTTPS | Nginx，真正对外服务 |
| 3000 | （约定）Node | `daydayup-web` SSR 容器 |
| 5432 | PostgreSQL | `daydayup-db` |
| 6379 | Redis | `daydayup-redis` |
| 8080 | （约定）HTTP 备选 | `daydayup-api` FastAPI 容器 |
| 8081 | （约定）开发用 | 第 02 篇的 `python3 -m http.server` |

`0–1023` 是特权端口，只有 root 能绑——这就是为什么 Nginx 由 root 启动 master 进程，再派生 `www-data` 的 worker。

### 关键概念：监听地址比端口更重要

```text
0.0.0.0:80      所有网卡都收 —— 公网可访问
127.0.0.1:3000  只收本机回环 —— 公网绝对连不上，这是故意的
[::]:80         所有 IPv6 网卡（通常同时兼容 IPv4）
```

第 01 篇定的约定「只有 Nginx 对外、其余只绑回环」，落实到这里就是：`ss -lntp` 里 `daydayup-web` 必须是 `127.0.0.1:3000`。如果哪天变成 `0.0.0.0:3000`，就意味着任何人可以绕过你的鉴权和限流直连应用——线上事故的经典来源。

### 三种连接失败，是三种不同的病

```bash
curl -v http://203.0.113.10:3000/
```

| 报错 | 含义 | 去查什么 |
|---|---|---|
| `Connection refused` | 包到达了机器，但那个端口没人监听 | 服务挂了 / 端口写错 / 进程只绑了 `127.0.0.1` 而你从外面打 |
| `Connection timed out` | 包根本没回应 | 云安全组、`ufw`、路由不通、对方 IP 错 |
| `Network is unreachable` | 你自己的机器没有到那里的路 | 本机网络、VPN、IPv6-only 环境 |

浏览器侧同样区分：`ERR_CONNECTION_REFUSED` 对应前者，`ERR_TIMED_OUT` 对应后者。看到 `ERR_EMPTY_RESPONSE` 则是「连上了但对方没说话就断了」——通常是上游进程崩溃或协议不匹配（比如把 HTTPS 转给了 HTTP 端口）。

## 四、正向代理与反向代理

这是最容易被混的一组概念，区别只有一句话：**代理站在谁那边**。

### 正向代理（forward proxy）：替客户端说话

客户端不能/不便直接访问目标，于是把自己的请求交给一台「代理服务器」，让它替自己去取。

```text
你的浏览器 ──► 正向代理 ──► 目标网站
（目标只看到代理的 IP，不知道你）
```

用途：公司出口统一访问控制、加速缓存、内网机器共用一个公网 IP 上网。配置方式是浏览器或环境变量里指定，例如：

```bash
curl -x http://proxy.internal:3128 https://api.openai.com/v1/models
#   -x 指定正向代理，协议://地址:端口
export HTTPS_PROXY=http://proxy.internal:3128   # 让绝大多数命令行工具走代理
unset HTTPS_PROXY                                # 用完取消，否则下次访问内网也绕远路
```

> 报错 `curl: (56) Received HTTP code 407 from proxy after CONNECT` ——代理要求身份认证，不是目标站的问题。

### 反向代理（reverse proxy）：替服务端说话

客户端以为自己直连网站，实际上打到的是一台代理机，它再把请求转给内网里真正的服务，并把响应原路带回。

```text
互联网用户 ──► Nginx（notes.example.com:443）
                 ├─ /daydayup/*  → 本地静态文件 /srv/daydayup/current
                 ├─ /_nuxt/*     → 静态资源缓存
                 └─ /api/*       → 127.0.0.1:8080  daydayup-api
```

为什么需要它——这四个理由是后端设计里真正重要的部分：

1. **端口收敛**：公网只需要开 80/443。3000、8080、5432 全部躲在内网。
2. **多域名复用一台机器**：靠 `server_name` 让 `notes.example.com` 和 `api.example.com` 共用一个公网 IP。
3. **TLS 只终止一次**：证书装在 Nginx，内部服务走明文 HTTP，省掉每个服务各自配证书。
4. **加一层通用能力**：gzip、缓存头、限流、日志、健康检查、灰度分流都在 Nginx 做，业务代码不用重复实现。

对前端工程师来说还有一个附加价值：**解决跨域**。当你的 `/api` 和页面同源（都由 Nginx 同一域名转发），浏览器根本不会产生 CORS 问题。

> 一句话记忆：正向代理隐藏**客户端**（服务器不知道是谁在访问），反向代理隐藏**服务端**（客户端不知道是哪个进程在处理）。

### 反向代理必须带上的两个头

请求经 Nginx 转发后，上游看到的「客户端 IP」永远是 `127.0.0.1`——这会让日志和限流全部失效。所以必须显式传原始信息：

```nginx
proxy_set_header Host              $host;              # 让上游知道用户请求的是哪个域名
proxy_set_header X-Real-IP         $remote_addr;        # 真实客户端 IP
proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;  # 经过的代理链，追加而非覆盖
proxy_set_header X-Forwarded-Proto $scheme;             # 用户最初用的是 http 还是 https
```

忘了 `X-Forwarded-Proto` 的典型症状：Nginx 已经终结了 TLS，但应用以为自己收到的是 HTTP，于是把每个请求都 301 到 https，浏览器报 `Too many redirects`。这个坑在第 05 篇会完整复现。

## 五、一次 HTTPS 请求的完整链路

把上面所有东西串起来。以下是一次 `GET https://notes.example.com/api/stats` 的时间线：

```text
1. 浏览器查内存 DNS 缓存 → 未命中
2. 查操作系统/hosts → 未命中
3. 向 223.5.5.5 发起 DNS 查询（UDP 53）→ 拿到 A 记录 203.0.113.10，TTL 600
4. TCP 三次握手 → 203.0.113.10:443
   ⚠️ 此处可能被云安全组或 ufw 拦掉 → 表现为 timed out
5. TLS 握手：验证证书（域名是否匹配、是否过期、链是否完整）→ 协商对称密钥
   ⚠️ 证书过期/域名不匹配 → 浏览器直接拦截，你的服务代码根本没被执行
6. 发送 HTTP 请求 → Nginx 按 server_name 选中 server 块
7. Nginx 按 location 最长前缀匹配命中 `/api/` → 走 proxy_pass
   ⚠️ 上游没起 → Nginx 自己返回 502/504，日志在 error.log
8. 请求转给 127.0.0.1:8080 的 daydayup-api
9. FastAPI 处理，必要时查 daydayup-db:5432 / daydayup-redis:6379
10. 响应沿原路返回，Nginx 追加响应头（gzip、X-Frame-Options 等）
11. 浏览器收到 → 按 Content-Type 解析 → 渲染
```

### 用 curl 复现这条链路

```bash
curl -v https://notes.example.com/api/stats
```

关键输出逐段解读：

```text
* Host notes.example.com:443 was resolved.
* IPv4: 203.0.113.10
    ↑ 第 3 步 DNS。这里如果 IP 是旧的，问题在解析层，不是服务器

*   Trying 203.0.113.10:443...
* Connected to notes.example.com (203.0.113.10) port 443
    ↑ 第 4 步 TCP。没这行而是 timed out → 防火墙/安全组/服务未监听

* SSL connection using TLSv1.3 / AEAD-AES256-GCM-SHA384
    ↑ 第 5 步 TLS。若报 curl: (60) SSL certificate problem，证书或证书链有问题

> GET /api/stats HTTP/1.1
> Host: notes.example.com
> User-Agent: curl/8.5.0
> Accept: */*
    ↑ 第 6 步，看清你到底发了什么。Host 不对会让 Nginx 落到 default server

< HTTP/2 200
< server: nginx/1.24.0
< content-type: application/json
< date: Sat, 07 Dec 2026 07:30:12 GMT
    ↑ 第 10–11 步。status 决定后面往哪查：
      200 但内容不对 → 是应用逻辑
      404 → 路径没匹配到 location，或 location 指向的文件/接口不存在
      502/504 → Nginx 到上游这段断了
```

其他三个高频调试参数：

```bash
curl -sS -o /dev/null -w 'dns=%{time_namelookup} connect=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total}\n' \
  https://notes.example.com/daydayup/
#   -s 静默  -S 但仍打印错误  -o /dev/null 丢弃响应体只看耗时
#   -w 自定义输出，分段计时——判断「慢在 DNS 还是慢在上游」就靠这一行

curl -I https://notes.example.com/daydayup/
#   -I 只发 HEAD 请求拿响应头，检查缓存头、gzip、重定向目标时最快

curl -H 'Host: notes.example.com' http://127.0.0.1/
#   在服务器内部跳过 DNS 与外网，直接测 Nginx 是否正确按域名分发
```

## 六、出问题先看哪里（分层定位顺序）

顺序永远从外到内、从便宜到昂贵。每层都用一条命令证明「我这一层是好的」，然后再往下：

| 层 | 命令 | 通不过说明 |
|---|---|---|
| 解析 | `dig +short notes.example.com` | IP 不对 → 域名控制台改记录，或本机 hosts/缓存 |
| 端口可达 | `nc -vz 203.0.113.10 443` | 不通 → 安全组 / `ufw` / Nginx 未监听 443 |
| TLS | `curl -vI https://notes.example.com/` | 证书错误 → 证书过期或没 reload |
| Nginx | 看 `/var/log/nginx/access.log` 有没有这条请求 | 没有 → 请求根本没到 Nginx，问题在上面三层 |
| 分发 | `nginx -T \| grep -A5 'location /api'` | 匹配错 location → 优先级或写错 |
| 上游 | `curl -v http://127.0.0.1:8080/stats` | 不通 → 进程挂了，看 `docker logs daydayup-api` |
| 依赖 | `docker exec daydayup-api python -c "import socket;print(socket.connect_ex(('daydayup-db',5432)))"` | 输出非 0 → 容器网络或数据库没起 |

> 最重要的一条经验：**先证明请求有没有到你的 Nginx**。access log 里没记录 → 问题在 DNS/防火墙/TLS，跟你写的代码毫无关系。这一步能把你从「怀疑自己代码」的错误方向上拉回来，省下最多时间。

## 动手任务

1. 用 `dig` 分别查询你的域名和 `github.com`，记下各自的 TTL 与 A 记录条数，解释为什么 `github.com` 有多个 IP。
2. 在你电脑上对 `203.0.113.10` 依次测试 22、80、443、3000 四个端口（`nc -vz`），把结果做成表：哪些 refused、哪些 timeout，并说出各自的原因。3000 应该是 timeout/refused——**这正是它没对公网开放的证据**。
3. 用带 `-w` 的 `curl` 测你线上首页五次，把 `time_connect` 与 `time_starttransfer` 抄下来，判断瓶颈是网络往返还是应用生成页面。
4. 手动制造一次「Host 头不匹配」：`curl -v -H 'Host: unknown.example.com' http://203.0.113.10/`，观察 Nginx 把请求交给了哪个 `server` 块，并解释为什么。

参考：[MDN HTTP 概览](https://developer.mozilla.org/zh-CN/docs/Web/HTTP/Overview)、[Cloudflare：什么是反向代理](https://www.cloudflare.com/learning/cdn/glossary/reverse-proxy/)、[curl 手册](https://curl.se/docs/manpage.html)、[Mozilla HTTPS 入门](https://info.hackthebox.com/rs/760-KGP-962/images/ssl-tls-handshake-infographic.pdf)

下一篇开始动手：[Nginx 安装与配置结构](/backend-ops/04-nginx-setup)。
