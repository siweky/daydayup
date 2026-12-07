---
title: "Nginx 安装与配置结构：把大门先立起来"
description: "Ubuntu 上安装 Nginx、看懂 nginx.conf 与 sites-available 的层级关系、掌握 nginx -t / -T、systemctl 重载，并写出第一个可用的 server 块"
category: "backend-ops"
date: "2026-12-07"
---

## 一、Nginx 是什么，为什么默认选它

Nginx 是一个用 C 写的高性能 Web 服务器，但在实际项目里它承担的角色通常有三个，你几乎只需要用后两个：

- **静态文件服务器**：直接把 `/srv/daydayup/current` 里的 HTML/CSS/JS 吐给浏览器，这是本模块的第一种用法。
- **反向代理**：把 `/api/` 转给 Node/Python 服务，把 TLS、限流、缓存、日志这些通用能力集中在一处。
- **负载均衡**：上游有多个实例时轮流分发。

对一个人维护项目的前端来说，装 Nginx 的收益很直接：**你的应用不用监听 80 端口、不用自己处理 HTTPS、不用自己写 gzip 和缓存头**，而且换后端语言时这些配置一行都不用改。

> 你会看到另一个名字 Caddy。它自动签 HTTPS 证书、配置极简，个人项目确实好用。这里选 Nginx 是因为它是行业默认，学会了能看懂别人的服务器和绝大多数教程、托管面板。

## 二、安装

```bash
sudo apt update            # 刷新软件源索引，不做这步 install 可能装到旧版本
sudo apt install -y nginx  # -y 对「是否继续」自动答是，脚本与非交互场景必须带

nginx -v                   # nginx version: nginx/1.18.0 (Ubuntu)
sudo systemctl status nginx
#  ● nginx.service - A high performance web server and a reverse proxy server
#     Loaded: loaded (/lib/systemd/system/nginx.service; enabled; preset: enabled)
#     Active: active (running) since Sat 2026-12-07 16:02:11 CST; 5s ago
# enabled = 开机自启，apt 安装时已自动开启
```

装完在浏览器打开 `http://203.0.113.10/`，能看到 "Welcome to nginx!" 说明一切正常。Ubuntu 默认站点在 `/var/www/html`，配置在 `/etc/nginx/sites-enabled/default`。

> **先处理端口冲突**：如果你之前用 `python3 -m http.server 80` 或装过 Apache，`systemctl status nginx` 会报 `Failed to start nginx.service: Address already in use`。用 `sudo ss -lntp | grep :80` 找出占用者，停掉它（第 02 篇第 4 节）。

### 三种安装方式怎么选

| 方式 | 命令 | 适合 |
|---|---|---|
| apt 官方源 | `apt install nginx` | 绝大多数场景，省心，跟系统安全更新 |
| Nginx 官方源 | 见 [nginx.org/linux_packages](https://nginx.org/en/linux_packages.html) | 需要较新版本或 `http_v3_module` 等新模块 |
| Docker | `docker run -d -p 80:80 nginx:alpine` | 全栈都容器化时（第 09 篇会用） |

## 三、配置文件到底长什么样

新手最大的困惑不是语法，而是「我该改哪个文件」。Ubuntu 的 Nginx 是一套**层层 include 的结构**：

```text
/etc/nginx/nginx.conf                    ← 主配置，全局设置，一般别乱改
├── user www-data;                       运行 worker 的用户
├── worker_processes auto;               进程数，auto = CPU 核数
├── error_log /var/log/nginx/error.log;  全局错误日志位置
├── events { worker_connections 1024; }  单进程最大连接数
└── http {                               ← 所有 HTTP 服务的大容器
    ├── include /etc/nginx/mime.types;                   扩展名 → Content-Type
    ├── access_log /var/log/nginx/access.log;            全局访问日志
    ├── sendfile on;  gzip on;  keepalive_timeout 65;    通用开关
    ├── include /etc/nginx/conf.d/*.conf;                ← 红帽系风格放这里
    └── include /etc/nginx/sites-enabled/*;              ← Ubuntu 风格放这里
```

Ubuntu 的约定是「**一站点一文件 + 软链开关**」：

```text
/etc/nginx/sites-available/daydayup    ← 你编辑的真实文件
        │ 软链接
        ▼
/etc/nginx/sites-enabled/daydayup      ← 存在 = 生效；删除软链 = 下线
```

这样开关一个站点只需增删软链，配置本身不会丢，也不会出现「删了找不回来」。

> 为什么会有 `conf.d` 和 `sites-enabled` 两套？前者是 RHEL/CentOS 的习惯（文件名即站点，全放一个目录），后者是 Debian/Ubuntu 引入的目录约定。**两者都会被加载**，同一份配置不要在两处都写，否则你会得到 `conflicting server name` 警告。本模块统一用 `sites-available`。

### 一次看清「Nginx 实际生效的完整配置」

这是最有用的一条命令，别一个个文件去拼：

```bash
sudo nginx -T > /tmp/nginx-full.conf
#   -T 把主配置 + 所有被 include 的文件按最终顺序拼接打印，等于 Nginx 眼中的真相
#   ⚠️ 会包含证书路径、可能的密钥等敏感信息，不要贴到公开 Issue 里

sudo nginx -T | grep -n 'server_name\|listen\|location'
# 快速看清有哪些 server、各监听什么、匹配了哪些路径
```

## 四、日常四个动作

```bash
sudo nginx -t
#   -t 测试配置语法与语义，改完必跑，这是肌肉记忆
# 成功输出：
#   nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
#   nginx: configuration file /etc/nginx/nginx.conf test is successful

sudo systemctl reload nginx
# reload：平滑重载——老连接处理完才切换新配置，用户无感。日常永远用它
# restart：先停后起，会掐断所有正在进行的请求。只在装模块、改 worker 数时用
# sudo nginx -s reload  # 等价写法，不经过 systemd

sudo systemctl enable --now nginx   # 设开机自启并立即启动
sudo systemctl stop nginx           # 停服务（端口会立刻不监听，别在生产白天做）
```

### 语法检查的常见报错

| 报错 | 真实原因 | 怎么修 |
|---|---|---|
| `nginx: [emerg] unknown directive "proxy_passs" in /etc/nginx/sites-enabled/daydayup:23` | 指令拼错 | 看行号 23，对照官方文档改拼写 |
| `nginx: [emerg] "server" directive is not allowed here in ...` | `server` 写到了 `http` 块外面 | 放进 `http { }` 内；`sites-available` 里的文件只写 `server { }`，不要再套 `http` |
| `nginx: [emerg] directive "location" has no closing "}" in ...` | 括号不配对 | 缺分号或 `}`。Nginx 每条指令必须以 `;` 结尾 |
| `nginx: [emerg] bind() to 0.0.0.0:80 failed (98: Address already in use)` | 80 被别的进程占 | `sudo ss -lntp \| grep :80` 找到并停掉对方 |
| `nginx: [warn] conflicting server name "notes.example.com" on 0.0.0.0:80, ignored` | 两个文件都定义了同名的 `server` | 删掉 `default` 或另一个重复软链 |
| `nginx: [emerg] open() "/etc/nginx/sites-enabled/daydayup" failed (2: No such file or directory)` | 软链指向的文件被删了 | `sudo rm /etc/nginx/sites-enabled/daydayup` 清掉死链 |

## 五、写出第一个 server 块

在 `/etc/nginx/sites-available/daydayup` 写入最小可跑版本（先不管反向代理）：

```nginx
# 文件：/etc/nginx/sites-available/daydayup
server {
    listen 80;
    listen [::]:80;                 # 同时监听 IPv6；服务器没有 IPv6 时可注释掉
    server_name notes.example.com;  # 匹配 Host 头；写多个用空格分隔

    root /srv/daydayup/current;     # 站点根目录（本模块 baseURL=/daydayup/，见第 05 篇）

    access_log /var/log/nginx/daydayup.access.log;
    error_log  /var/log/nginx/daydayup.error.log warn;
    # 单独一份日志，排障时不用在混排的 access.log 里 grep 域名

    location / {
        try_files $uri $uri/ =404;
        # $uri 先按原路径找文件 → 再当目录找 index → 都没有就返回 404
        # 不写这行时，找不到文件的行为取决于更底层的默认，容易看到奇怪的 403
    }
}
```

启用它：

```bash
sudo ln -s /etc/nginx/sites-available/daydayup /etc/nginx/sites-enabled/daydayup
sudo rm -f /etc/nginx/sites-enabled/default   # 移掉欢迎页，避免它继续作为 default_server
sudo nginx -t && sudo systemctl reload nginx
```

验证：

```bash
curl -sI -H 'Host: notes.example.com' http://127.0.0.1/daydayup/
# HTTP/1.1 200 OK
# server: nginx/1.18.0
# content-type: text/html
```

> **`server_name` 与 default server**：Nginx 收到请求后按 `Host` 头挑选 `server` 块。没有任何一块匹配时，会落到**该端口的默认 server**（第一个加载的，或显式标了 `listen 80 default_server` 的）。这就是为什么用 IP 直接访问还能看到页面——它是 `default` 那个文件在服务。留着它没有坏处，但要知道：任何拼错域名指到你 IP 的请求，都会被它接住。

## 六、目录与权限：Nginx 为什么读不到你的文件

Nginx 的 worker 进程以 `www-data` 用户运行，而你的站点在 `/srv/daydayup/current`（属主 `deploy`）。这决定了：

```bash
sudo -u www-data cat /srv/daydayup/current/daydayup/index.html
# 用 nginx 的身份读一次，这是判断「403 是不是权限」最快的方法

namei -l /srv/daydayup/current/daydayup/index.html
# 逐级打印路径权限，一眼看出哪一级缺 x：
# f: /srv/daydayup/current/daydayup/index.html
# drwxr-xr-x /
# drwxr-xr-x srv
# drwxr-xr-x daydayup      ← 这里若是 drwx------ 就是断点
# lrwxrwxrwx current
# drwxr-xr-x daydayup
# -rw-r--r-- index.html
```

推荐的一次性修正：

```bash
sudo chown -R deploy:www-data /srv/daydayup
sudo find /srv/daydayup -type d -exec chmod 750 {} +   # 目录：组内可读可进
sudo find /srv/daydayup -type f -exec chmod 640 {} +   # 文件：组内可读
```

把 `www-data` 放进属组、目录给 `750`、文件给 `640`，既让 Nginx 能读，又不把内容暴露给机器上其他用户。第 02 篇里给的「`chmod -R o+rX`」是更宽松的做法，单机自用可以，多租户环境不要用。

## 七、出问题先看哪里（Nginx 层）

| 现象 | 先看 | 说明 |
|---|---|---|
| 改了配置没生效 | `sudo nginx -t` 有没有报错 | 语法错误时 reload 会失败，配置根本没换 |
| reload 报 `The service is not running` | `systemctl status nginx` | 服务挂了，先 `start` |
| 502 Bad Gateway | `/var/log/nginx/daydayup.error.log` | 上游没起或地址错，第 06 篇细讲 |
| 403 Forbidden | `namei -l` + `sudo -u www-data cat` | 权限，或 `index` 文件不存在 |
| 404 Not Found | `location` 匹配与 `root`/`alias` | 拼出来的磁盘路径对不对，第 05 篇 |
| 完全连不上 | `ss -lntp \| grep nginx` | 有 nginx 在监听吗？没有就是没启动或配置里没 `listen` |
| 只有部分请求异常 | access log 里对应那行的 status | 先定位是哪条路径、哪个状态码 |

固定三步：`nginx -t` → `ss -lntp` → `tail -50 <error.log>`。绝大多数问题在这三步里就有答案。

## 动手任务

1. 装上 Nginx，用 `sudo nginx -T` 导出完整配置，数一数一共 include 了几个文件、定义了几个 `server` 块。
2. 按本节写出 `daydayup` 站点（先只服务静态首页），用 `curl -sI -H 'Host: notes.example.com' http://127.0.0.1/daydayup/` 拿到 200。
3. 制造并修复三个错误，把报错原文抄进笔记：
   - 删掉某行的分号 → 观察 `[emerg] unknown ...` 具体提示与行号
   - 在 `sites-enabled/` 里再建一个同名 `server_name` 的文件 → 观察 `conflicting server name` 警告
   - 把 `root` 指向不存在的目录 → 观察 404 与 error log 里 `No such file or directory` 那行的完整路径（它会把 Nginx 拼出来的绝对路径打出来，这是排 404 最有价值的信息）
4. 把 `access_log` 与 `error_log` 改成站点独立文件，reload 后访问一次，确认日志真的写进了新文件（`sudo ls -l /var/log/nginx/`）。

参考：[Nginx 官方 Beginner's Guide](https://nginx.org/en/docs/beginners_guide.html)、[nginx.org 指令索引](https://nginx.org/en/docs/dir.html)、[Ubuntu Nginx 官方文档](https://documentation.ubuntu.com/apache-kafka/attachment/854b5d0b-e22c-491d-a36c-7c278f785915/5.Nginx%20Basics.pdf)

接着看 [静态站点与反向代理配置](/backend-ops/05-nginx-static-and-proxy)。
