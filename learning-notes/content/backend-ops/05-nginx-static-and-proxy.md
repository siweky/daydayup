---
title: "Nginx 静态站点与反向代理：常用配置片段与坑"
description: "root 与 alias 的区别、location 匹配优先级、SPA 回退、缓存与 gzip、HTTPS 证书、proxy_pass 转发与 WebSocket 升级，附一份可直接替换使用的完整站点配置"
category: "backend-ops"
date: "2026-12-07"
---

## 一、先把 location 的匹配规则搞清楚

`location` 是 Nginx 配置里唯一需要「理解」而不是「抄」的部分。抄来的配置在路径稍有变化时就会失效。

```nginx
location  =  /api            { ... }   # 精确匹配：只有 URL 完全等于 /api 才进这里
location  ^~ /_nuxt/         { ... }   # 前缀匹配且一旦命中就停止，不再看正则
location  ~  \.(jpg|png)$    { ... }   # 正则匹配（区分大小写）
location  ~* \.(css|js)$     { ... }   # 正则匹配（忽略大小写）
location  /                  { ... }   # 普通前缀匹配，兜底
```

匹配优先级：**精确 `=` > 最长前缀 `^~` > 按书写顺序的正则 `~`/`~*` > 普通前缀**。

最常见的翻车点：写了 `location ~* \.(js|css)$` 做长期缓存，同时又有 `location ^~ /api/` 转发到后端。此时 `/api/app.js` 会被哪条接走？答案取决于你有没有用 `^~`——加了就一定是 `/api/`，没加则正则优先，请求被当静态文件处理，返回 404。

## 二、静态站点：root 与 alias

### 这两个词的区别是「拼路径」的方式

```text
root  : 最终路径 = root + 完整 URI
alias : 最终路径 = alias + URI 去掉 location 前缀后的剩余部分
```

本站的 `nuxt.config.ts` 里 `app.baseURL = '/daydayup/'`，所以 `npx nuxi generate` 出来的产物结构是：

```text
.output/public/
└── daydayup/
    ├── index.html
    ├── 404.html
    └── _nuxt/...
```

**两种正确写法**，选一种，全系列后续都用第一种：

```nginx
# 写法 A：root + 产物里保留一层 daydayup/ 目录
root /srv/daydayup/current;
# URL /daydayup/_nuxt/entry.abcd1234.js
#   → 磁盘 /srv/daydayup/current/daydayup/_nuxt/entry.abcd1234.js   ✅

# 写法 B：alias 把前缀吃掉
location /daydayup/ {
    alias /srv/daydayup/current/daydayup/;
}
# URL /daydayup/_nuxt/entry.abcd1234.js
#   → 磁盘 /srv/daydayup/current/daydayup/ + _nuxt/entry.abcd1234.js  ✅
```

> ⚠️ 两个必须记住的细节：
> 1. `location /daydayup/` 与 `alias /path/daydayup/` **结尾的斜杠必须同时有或同时没有**。写成 `alias /srv/daydayup/current/daydayup`（少斜杠）会把结果拼成 `...daydayup_nuxt/entry.js`，404 且很难想明白原因。
> 2. `alias` 只能写在 `location` 里，写在 `server` 层级会报错：`"alias" directive is not allowed here`。

### 找不到文件时给谁兜底

```nginx
location / {
    try_files $uri $uri/ /daydayup/index.html;
    # $uri      先找完全同名的文件
    # $uri/     再当目录找里面的 index
    # 最后的 /daydayup/index.html 是「都没有就内部重定向到这里」
    # 去掉这一段，静态站缺页会直接 404
}

error_page 404 /daydayup/404.html;   # Nuxt generate 会产出 404.html，用它接管
```

`try_files` 最后一项写成 `/xxx.html` 是**内部重写**（浏览器地址栏不变），写成 `=404` 是直接返回 404，写成 `301` 前缀才是跳转。

### 让静态资源被浏览器长期缓存

Nuxt/Vite 打包出的文件名带 hash（`entry.abcd1234.js`），内容变了文件名就变，因此可以放心缓存一年：

```nginx
location ^~ /daydayup/_nuxt/ {
    expires 1y;                              # 输出 Expires 头
    add_header Cache-Control "public, max-age=31536000, immutable";
    access_log off;                          # 这类请求量大，不写日志省磁盘
    try_files $uri =404;                     # 带 hash 的文件不存在就是真不存在，别回退 index
}

location ~* \.(html|htm)$ {
    expires -1;                              # 关闭缓存
    add_header Cache-Control "no-cache, must-revalidate";
    # HTML 永远不长期缓存，否则用户拿不到新版本，是最常见的「发布后看不到变化」原因
}
```

> ⚠️ 上面两条会打架：`_nuxt/` 走 `^~` 优先命中，`.html` 走正则。因为 `^~` 优先于正则，`/daydayup/_nuxt/xxx.html`（如果存在）会命中第一条而不是第二条。这正是我们想要的，但要意识到规则在起作用。

### gzip 压缩

```nginx
gzip on;
gzip_vary on;                    # 响应头加 Vary: Accept-Encoding，避免 CDN 串内容
gzip_min_length 1024;            # 小于 1KB 不值得压
gzip_comp_level 5;               # 1–9，5 是性价比点，9 只是 CPU 换零点几 KB
gzip_types text/plain text/css application/javascript application/json
             image/svg+xml text/xml application/xml;
# 注意：gzip_types 里不要重复写 text/html，它默认就压
```

验证是否生效（必须带 `Accept-Encoding`，否则 Nginx 不会压）：

```bash
curl -sI -H 'Accept-Encoding: gzip' -H 'Host: notes.example.com' \
  http://127.0.0.1/daydayup/_nuxt/entry.abcd1234.js | grep -i 'content-encoding\|cache-control'
# content-encoding: gzip
# cache-control: public, max-age=31536000, immutable
```

## 三、反向代理：把 /api 交给后端

### upstream 先定义「有哪些后端」

```nginx
# 放在 http 层级（sites-available 文件的最外层，server 之前）
upstream daydayup_web {
    server 127.0.0.1:3000 max_fails=3 fail_timeout=30s;
    # keepalive 需写在 upstream 里才生效：长连接复用到上游，省 TCP 握手
    keepalive 32;
}

upstream daydayup_api {
    server 127.0.0.1:8080 max_fails=3 fail_timeout=30s;
    keepalive 32;
}
# max_fails=3 fail_timeout=30s：30 秒内失败 3 次，就把它标记为不可用 30 秒
# 只有一个后端时这行没什么用，多台机器时才体现负载均衡价值
```

### 转发块：四个头不能省

```nginx
location /api/ {
    proxy_pass http://daydayup_api;      # 注意结尾不带路径，见下方陷阱
    proxy_http_version 1.1;              # 用 1.1 才能配合 keepalive 与 WebSocket
    proxy_set_header Connection "";      # 清空 Connection 头，否则 keepalive 失效

    proxy_set_header Host              $host;
    proxy_set_header X-Real-IP         $remote_addr;
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;

    proxy_connect_timeout 5s;            # 建立连接超时，上游挂了多久放弃
    proxy_send_timeout    60s;           # 向上游写数据的超时
    proxy_read_timeout    60s;           # 等上游响应的超时（大文件/慢接口要调大）
    proxy_next_upstream error timeout http_502;  # 遇到这些情况换下一台（单机时无意义）
}
```

### `proxy_pass` 结尾有没有斜杠，行为完全不同

这是 Nginx 第一大坑：

```nginx
location /api/ {
    proxy_pass http://daydayup_api;          # 不带 URI：原样转发 /api/stats
    proxy_pass http://daydayup_api/;         # 带 /：把 /api/ 前缀替换成 /，上游收到 /stats
    proxy_pass http://daydayup_api/v1;       # 上游收到 /v1/stats
}
```

**记忆法**：`proxy_pass` 只要带了任何路径（哪怕只是 `/`），Nginx 就会把 `location` 匹配到的前缀替换掉；不带路径则原样透传。

所以：FastAPI 的路由本身就以 `/api` 开头时 → 用**不带斜杠**的写法；后端路由是 `/stats` 而你希望对外是 `/api/stats` → 用**带斜杠**的写法。选错了就会看到一片 404，且 Nginx 日志显示 404 来自上游而不是 Nginx 本身（`server: nginx` 头仍在，但响应体是后端的 JSON 错误）。

### WebSocket / SSE 需要单独配置

普通 `proxy_pass` 默认 HTTP/1.0 且不转 Upgrade 头，SSE（本站 AI Agent 相关页面用到）和 WebSocket 会「连上但没数据」。

```nginx
location /api/stream/ {
    proxy_pass http://daydayup_api;
    proxy_http_version 1.1;
    proxy_set_header Upgrade    $http_upgrade;   # 转发 WebSocket 协商头
    proxy_set_header Connection "upgrade";
    proxy_buffering off;                          # 关键：关掉缓冲，逐块下发
    proxy_cache off;
    proxy_read_timeout 3600s;                     # 长连接不能被 60s 超时切断
}
```

> 症状对照：SSE 只在服务端结束时一次性返回全部内容 → 忘了 `proxy_buffering off`；WebSocket 握手返回 400/502 → 忘了 Upgrade/Connection 两个头；长连接每 60 秒准点断开 → `proxy_read_timeout` 太短。

### SSR 站点整站转发

```nginx
location / {
    proxy_pass http://daydayup_web;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_set_header Host              $host;
    proxy_set_header X-Real-IP         $remote_addr;
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    # 第 03 篇提到的 Too many redirects 就靠最后一行避免
}
```

## 四、HTTPS：一条命令搞定证书

```bash
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d notes.example.com
#   --nginx 让 certbot 直接改 Nginx 配置：申请证书 + 写入 listen 443 + 加 80→443 跳转
#   -d 域名，可以有多个 -d，但每个都要已解析到本机

sudo certbot renew --dry-run        # 演练续期，证书 90 天到期，别等到过期才发现自动续期是坏的
sudo systemctl list-timers | grep certbot   # 确认有定时任务，没有就自己加 systemd timer
```

> 申请失败最常见的三种原因：
> - `DNS problem: NXDOMAIN looking up A for notes.example.com` ——域名没解析或解析还没生效，先过第 03 篇的 `dig`。
> - `Timeout during connect (likely firewall problem)` ——80 端口不可从公网访问（安全组、ufw，或你已经在 80 上只放了 443 跳转而 certbot 还没配）。certbot 走 HTTP-01 验证，必须能访问 `http://域名/.well-known/acme-challenge/`。
> - `too many certificates already issued` ——Let's Encrypt 速率限制（同一组域名每周 5 张）。改用 `--staging` 调试，成功后再正式申请。

手动版本的 HTTPS 片段（certbot 生成的等价物）：

```nginx
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;                          # 老版本 Nginx 写 listen 443 ssl http2;
    server_name notes.example.com;

    ssl_certificate     /etc/letsencrypt/live/notes.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/notes.example.com/privkey.pem;
    # 一定要是 fullchain.pem（含中间证书）。用 cert.pem 在浏览器可能正常，在 curl/小程序里报证书链不完整

    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:SSL:10m;  # 复用会话，省一次完整握手
    ssl_session_timeout 1d;
}

server {
    listen 80;
    server_name notes.example.com;
    return 301 https://$host$request_uri;   # 末尾不要加分号以外的内容；这样写保留原路径与查询串
}
```

## 五、其他高频片段

### 限制上传体积

```nginx
client_max_body_size 10m;
# 默认 1m。上传稍大的文件会得到 413 Request Entity Too Large
# 写在 http / server / location 任一层级均可，就近生效
```

### 基础限流（防爬虫打爆接口）

```nginx
# http 层级定义
limit_req_zone $binary_remote_addr zone=api_limit:10m rate=10r/s;

# location 内使用
location /api/ {
    limit_req zone=api_limit burst=20 nodelay;
    # burst=20 允许突发 20 个请求排队；nodelay 让它们立即通过而不是慢下来
    # 超出则返回 503
}
```

### 安全响应头

```nginx
add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "SAMEORIGIN" always;
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
# always 不能省：不加的话 4xx/5xx 响应里不会带这些头
```

### 只允许指定 IP 访问后台

```nginx
location /manage {
    allow 203.0.113.1;    # 你自己家的出口 IP
    deny all;             # 顺序敏感：allow/deny 按书写顺序，第一条命中即生效
}
```

> 出口 IP 会随重连变化，用前先 `curl ifconfig.me` 确认。写错 `deny all` 会把自己关在门外，改完立刻在另一个终端验证。

## 六、完整站点配置（可直接替换域名与路径使用）

```nginx
# 文件：/etc/nginx/sites-available/daydayup
# 对应统一环境：静态优先，/api 走 FastAPI 容器，SSR 时把 location / 改成 proxy_pass

upstream daydayup_api {
    server 127.0.0.1:8080 max_fails=3 fail_timeout=30s;
    keepalive 32;
}

upstream daydayup_web {
    server 127.0.0.1:3000 max_fails=3 fail_timeout=30s;
    keepalive 16;
}

# 80 → 443
server {
    listen 80;
    listen [::]:80;
    server_name notes.example.com;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl;
    listen [::]:443 ssl;
    http2 on;
    server_name notes.example.com;

    ssl_certificate     /etc/letsencrypt/live/notes.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/notes.example.com/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    ssl_session_cache shared:SSL:10m;

    root /srv/daydayup/current;
    index index.html;

    charset utf-8;
    client_max_body_size 10m;

    access_log /var/log/nginx/daydayup.access.log combined;
    #   combined 是 Ubuntu nginx.conf 里已定义好的格式，直接引用即可
    #   ⚠️ 这里写的格式名必须已经被 log_format 定义过，否则 nginx -t 会报 unknown log format
    error_log  /var/log/nginx/daydayup.error.log warn;

    # 带 hash 的构建产物：一年强缓存
    location ^~ /daydayup/_nuxt/ {
        expires 1y;
        add_header Cache-Control "public, max-age=31536000, immutable" always;
        access_log off;
        try_files $uri =404;
    }

    # 接口：转发给 FastAPI 容器
    location ^~ /api/ {
        proxy_pass http://daydayup_api;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_connect_timeout 5s;
        proxy_read_timeout 60s;
    }

    # 流式接口（SSE）：单独一段，关缓冲
    location ^~ /api/stream/ {
        proxy_pass http://daydayup_api;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
    }

    # HTML 不缓存，其余走静态
    location ~* \.(html|htm)$ {
        expires -1;
        add_header Cache-Control "no-cache, must-revalidate" always;
        try_files $uri $uri/ /daydayup/404.html;
    }

    # 兜底：静态优先。整站切 SSR 时把这里改成 proxy_pass http://daydayup_web;
    location / {
        try_files $uri $uri/ /daydayup/index.html;
    }

    # 隐藏文件与 git 目录
    location ~ /\.(git|env|htaccess) {
        deny all;
    }

    error_page 404 /daydayup/404.html;
    error_page 500 502 503 504 /daydayup/50x.html;
}
```

上线顺序（每步都有验证）：

```bash
sudo nginx -t                                  # 1. 语法必须过
sudo ln -sfn /etc/nginx/sites-available/daydayup /etc/nginx/sites-enabled/daydayup
sudo systemctl reload nginx                     # 2. 平滑生效
curl -sI https://notes.example.com/daydayup/    # 3. 首页 200
curl -sI https://notes.example.com/api/health   # 4. 接口 200（api 容器未起时会 502，属预期）
sudo tail -20 /var/log/nginx/daydayup.error.log # 5. 没有新报错
```

## 七、出问题先看哪里

| 现象 | 先查 | 典型原因 |
|---|---|---|
| 静态资源 404 | `sudo nginx -T \| grep -E 'root\|alias'`，再用 error log 里的完整路径 | root/alias 拼错；结尾斜杠不匹配；产物里没有那层 `daydayup/` |
| 刷新子页面 404 | 有没有 `try_files ... /index.html` | 前端路由的页面在磁盘上不存在 |
| 发布后用户看到旧页面 | HTML 是不是被缓存了 | 忘了给 `.html` 关缓存 |
| 接口全 404 | `proxy_pass` 尾部斜杠 | 前缀被吃掉或没被吃掉，和第 3 节对照 |
| 接口 502 | error log 有没有 `connect() failed (111: Connection refused)` | 后端进程没起、端口写错、只绑了别的地址 |
| SSE 拿不到流 | `proxy_buffering off` 在不在那段 location 里 | 配置写在了别的 location，没匹配上 |
| 大文件上传 413 | `client_max_body_size` | 默认 1m |
| 证书告警 | `openssl s_client -servername notes.example.com -connect 203.0.113.10:443 </dev/null \| sed -n '2p'` | 证书过期或域名不匹配 |

## 动手任务

1. 把第 04 篇的最小站点扩成第六节的完整配置（先不做 HTTPS，用 80 端口验证），逐条 `curl -sI` 验证首页、`/_nuxt/` 资源、`/api/`（此时应 502）。
2. 故意把 `proxy_pass http://daydayup_api;` 改成 `http://daydayup_api/;`，比较 `/api/health` 的响应差异，然后把后端日志里收到的路径抄下来——这一步做完，你就再也不会被这个问题卡住。
3. 用 `certbot --nginx` 给域名签上证书，跑 `certbot renew --dry-run` 确认续期可用。
4. 给站点加一条 `location ~* \.(png|jpg|svg|woff2)$`，缓存 30 天，并用 `curl -sI` 验证响应里出现了 `cache-control`。

参考：[Nginx location 匹配文档](https://nginx.org/en/docs/http/ngx_http_core_module.html#location)、[Let's Encrypt 客户端指南](https://eff-certbot.readthedocs.io/en/stable/using.html)、[Nginx 常见错误配方](https://www.nginx.com/resources/wiki/start/topics/recipes/)

下一篇：[Nginx 日志与 502/504/404 排查](/backend-ops/06-nginx-logs-and-errors)。
