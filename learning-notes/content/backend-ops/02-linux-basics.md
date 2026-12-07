---
title: "服务器与 Linux 基础：SSH、目录、权限、进程与端口"
description: "零基础入门：用密钥登录服务器、看懂 Linux 目录结构、掌握文件与权限命令、查看进程和端口占用，附常见报错与排查顺序"
category: "backend-ops"
date: "2026-12-07"
---

## 一、SSH：你怎么「登」上一台服务器

### 这是什么

SSH（Secure Shell）是一条加密通道，让你从自己的电脑远程执行另一台机器上的命令。Windows 的远程桌面是「看到对方的屏幕」，SSH 是「把自己的键盘接到对方的终端上」——服务器上通常没有屏幕，只有终端。

### 为什么要用它

你买的云主机只有一个公网 IP 和一个初始密码。所有后续工作——装 Nginx、传代码、看日志——都要通过 SSH 进去做。它也是唯一合理的远程管理方式：不加密的 Telnet 会把密码明文撒在网络里。

### 第一次登录

```bash
# ssh <用户名>@<主机地址>
#   -p 2222      指定端口，不写默认就是 22
#   -v           打印握手细节，连不上时第一个要加的参数
ssh root@203.0.113.10
# 首次连接会问：Are you sure you want to continue connecting (yes/no)?
# 这是在确认「这台服务器的指纹我没见过」，输 yes 后指纹写入 ~/.ssh/known_hosts
```

成功后提示符会变成 `root@ip-172-31-33-10:~#`。**看到 `#` 结尾说明你现在是 root**，先离开它：

```bash
# 创建普通用户 -m 会顺便建好家目录 /home/deploy
adduser deploy

# 给 deploy 授予 sudo 权限（在 sudo 组里）
usermod -aG sudo deploy
#   -a 追加（不写会变成「替换」，把人从其他组踢出去）
#   -G sudo 加入名为 sudo 的组

# 切到新用户验证
su - deploy
#   - 表示同时加载该用户的环境变量与家目录，一定要带
```

> 常见报错：`ssh: connect to host 203.0.113.10 port 22: Connection timed out` ——网络不通，九成是云厂商安全组没放行 22 端口，或者服务器防火墙拦了。它和 `Connection refused` 是不同的病：refused 说明包到了但没人监听（sshd 没起）。排查见本篇最后一节。

### 换成密钥登录（必做）

密码可以被暴力猜，20 位的随机密钥对不行。而且以后所有脚本、CI 部署都依赖密钥。

```bash
# 在你自己的电脑上执行（Git Bash / macOS / Linux 终端都可以）
ssh-keygen -t ed25519 -C "deploy@daydayup" -f ~/.ssh/daydayup
#   -t ed25519  密钥算法，比 rsa 短且快，现在没有理由不用
#   -C          注释，只是写进公钥方便识别，不影响安全
#   -f          输出文件名。不加就默认 id_ed25519 / id_ed25519.pub
# 随后提示 passphrase：留空 = 密钥文件本身不加密；设一个 = 更安全但每次要用需解锁

# 把「公钥」传到服务器（注意是 .pub 那个，私钥永远不外传）
ssh-copy-id -i ~/.ssh/daydayup.pub deploy@203.0.113.10
# Windows 没有 ssh-copy-id 时手动等价操作：
#   type 公钥内容 → 追加到服务器 ~/.ssh/authorized_keys
```

配好后写 `~/.ssh/config`，之后一条 `ssh daydayup` 就能进：

```ssh-config
# 文件路径：~/.ssh/config（Windows 下是 C:\Users\你\.ssh\config）
Host daydayup
    HostName 203.0.113.10
    Port 22
    User deploy
    IdentityFile ~/.ssh/daydayup
    IdentitiesOnly yes   # 只用上面指定的密钥，避免 ssh 把你其他密钥逐个试一遍被判定过多认证失败
```

最后一步——**关掉密码登录**，只留密钥。改 `/etc/ssh/sshd_config`：

```bash
sudo vim /etc/ssh/sshd_config
# PasswordAuthentication no
# PermitRootLogin no            # 禁止直接 root 登录，必须用 deploy + sudo
# PubkeyAuthentication yes

# 改完一定要先验证配置语法再重启，否则可能把自己锁在外面
sudo sshd -t                    # 没输出就是没错误
sudo systemctl restart ssh      # Ubuntu 是 ssh，CentOS 是 sshd
```

> **重启动作有把自己锁门外的风险**：先别关当前这个已连接的窗口，新开一个终端试 `ssh daydayup` 能否登录。确认能进，再关旧的。

### 动手练习 1

在自己电脑上配好 `~/.ssh/config`，做到只用 `ssh daydayup` 登录；然后故意把 `IdentityFile` 改成不存在的路径，观察报错，再改回来。

## 二、Linux 目录结构：东西该放哪

### 为什么要管这个

前端习惯把项目放在 `~/Desktop/xxx`。服务器上如果也这么放，会连累两件事：别的用户（比如 nginx 进程）读不到你的文件，以及你自己分不清哪个是业务数据、哪个是系统文件。Linux 的目录约定不是洁癖，它对应着权限模型和备份范围。

### 只需要记住这几个

```text
/bin      所有用户都要用的基础命令（ls、cp）
/sbin     只有 root 用的系统管理命令
/etc      配置文件，Nginx、SSH、systemd 全在这里
/home     普通用户的家目录，deploy 的东西在 /home/deploy
/root     root 用户的家目录，不要往这里放项目
/srv      对外提供服务的站点数据 —— 本模块的项目放这里
/var      会变化的数据：日志（/var/log）、缓存、数据库文件
/usr     系统安装的软件（/usr/share/nginx/html 是 Nginx 默认站点）
/tmp      临时文件，重启可能被清，别放重要数据
```

对应到统一实验环境：

```text
/srv/daydayup/
├── current -> /srv/daydayup/releases/20261207-1530   # 软链接，指向正在生效的版本
├── releases/
│   ├── 20261207-1530/    # 本次发布
│   └── 20261201-0910/    # 上一次发布（留着回滚）
├── shared/               # 跨版本共享：上传的图片、日志
├── docker-compose.yml
└── .env                  # 权限 600，只有 deploy 能读
```

> 为什么用「时间戳目录 + current 软链」：回滚时不需要重新部署，只把 `current` 指向上一个目录，一秒钟完成。这是第 10 篇部署实战的骨架，现在就先把目录建好。

### 常用文件命令（带注释）

```bash
pwd                        # 我在哪
ls -la                     # -l 详情  -a 含隐藏文件（以 . 开头的）
cd -                       # 回到上一个目录，比记路径快
tree -L 2                  # 两层目录树，没装就 apt install tree

mkdir -p /srv/daydayup/releases/20261207-1530
#   -p 递归创建，父目录不存在就一起建，且目录已存在也不报错

cp -a /srv/daydayup/src/. /srv/daydayup/releases/20261207-1530/
#   -a 归档模式，保留权限、时间、软链接（等价 -rp --preserve=all）
#   源路径以 /. 结尾 = 复制目录「里面的内容」而不是目录本身

mv old.md new.md           # 移动 = 重命名
rm -rf ./dist
#   -r 递归  -f 强制不询问
#   ⚠️ rm 没有回收站。执行前先 pwd，再 ls 确认你要删的东西真的在当前目录

cat file.log               # 全量打印（大文件会刷屏，别用）
less access.log            # 分页看：/关键字 搜索，n 下一个，G 跳到末尾，q 退出
head -20 file.txt          # 前 20 行
tail -f docker.log         # 实时跟踪新增内容（本篇第 5 节细讲）
wc -l access.log           # 统计行数

find /srv/daydayup -name "*.log" -mtime +7
#   -name 按名字匹配（要加引号，防止 shell 提前展开 *）
#   -mtime +7 修改时间在 7 天以前
du -sh *                   # 当前每一项各占多大空间，找「谁把磁盘吃满了」必用
df -h                      # 各挂载点使用情况
```

## 三、权限：`ls -l` 那一串字母到底在说什么

### 这是什么

Linux 用「属主 / 属组 / 其他人」三档，各配「读 r、写 w、执行 x」三种位，来控制谁能对一个文件做什么。

### 为什么前端会撞上它

最常见的三次：① Nginx 报 `403 Forbidden`，因为 `www-data` 用户读不到 `/srv/daydayup` 下的文件；② 脚本 `./deploy.sh: Permission denied`，因为没有执行位；③ 改 `.env` 时 `Permission denied`，因为它是 root 建的。

### 读一行权限

```text
-rw-r--r--  1 deploy deploy  3.2K Dec  7 15:30 index.html
drwxr-x---  2 deploy deploy  4.0K Dec  7 15:30 releases
^         ^  ^
│         │  └─ 硬链接数/子目录数
│         └──── 第三段：others 的权限
└────────────── 第一段 + 9 位：d 是目录，- 是文件；接下来三组分别属于 owner/group/other
```

`drwxr-x---` 翻译过来：目录；属主可读写进；同组的可读可进；其他人啥都不行。

对目录来说，`r` 是「能列出内容」，`x` 是「能进入 / 能访问里面的文件」。只有 `r` 没有 `x` 的目录，你能看到文件名但读不了内容——这是很多人 `chmod 644` 目录后 Nginx 报 403 的原因。

### 改权限

```bash
chmod 755 /srv/daydayup/releases/20261207-1530
# 三位数字 = owner / group / other，每位是 r=4 w=2 x=1 的和
#   755 → rwx r-x r-x   目录、脚本、站点静态资源的标准值
#   644 → rw- r-- r--   普通文件（HTML/JS/CSS/图片）的标准值
#   600 → rw- --- ---   密钥、.env 这类敏感文件
#   700 → rwx --- ---   只有自己能进的家目录式权限

chmod -R o+rX /srv/daydayup
#   -R 递归（先想清楚要不要递归，改错一片很难回退）
#   o+r 给 others 加读权限；大写 X 只给目录加执行位，不给普通文件加

chmod +x deploy.sh          # 等价于给所有人加 x，最常用的「脚本跑不起来」修复

chown -R deploy:deploy /srv/daydayup
#   同时改属主和属组；被 nginx 读的文件常见做法是 chgrp www-data + g+r
```

> 常见报错与真实含义：
> - `chmod: changing permissions of 'x': Operation not permitted` —— 文件不是你创建的，只有属主或 root 能改权限。加 `sudo`。
> - `This operation is not supported for this file type` —— 你在 Windows 挂载盘（如 `/mnt/f`）上 chmod，文件系统本身不存 Linux 权限位。
> - Nginx `403 Forbidden` 且文件明明存在 —— 从 `/` 一路到文件，**每一级目录**都需要 others（或 www-data 所在组）有 `x`。逐级 `namei -l /srv/daydayup/current/index.html` 会直接把哪一级断了打出来。

### 动手练习 2

`sudo -u www-data cat /srv/daydayup/current/index.html` ——用 Nginx 的身份去读你的首页。读不到就先用 `namei -l` 找断点，再用 `chmod`/`chown` 修好，直到能读出内容。

## 四、进程：谁在跑，跑得好不好

### 这是什么

进程就是正在运行的程序。你的 Nuxt 服务在服务器上就是一个 `node` 进程。查进程 = 确认「我以为起来了的东西是不是真的起来了」。

### 常用命令

```bash
ps aux | grep node
# ps 报告当前进程快照
#   a 含所有终端的进程  x 含没有控制终端的后台进程  u 显示属主与资源占用
# 典型输出：
# deploy   12345  0.8  6.2  1023456  98765 ?   Sl  15:30  0:12 node .output/server/index.mjs
#   PID 12345 是后面所有命令的入参；6.2 是内存占用百分比；Sl 是进程状态

ps -ef | grep nginx
# 另一种输出格式，e=全部进程 f=带父子关系树，适合看 master/worker

pgrep -af node
#   -a 同时打印命令行  -f 匹配整条命令而不只是进程名
# 只想拿 PID 时去掉 -a，直接接脚本：kill $(pgrep -f daydayup-web)

top                     # 实时刷新的任务管理器，P 按 CPU 排序，M 按内存排序，q 退出
htop                    # 更好用的彩色版，apt install htop

systemctl status daydayup-web
# 如果服务是用 systemd 托管的（第 10 篇会讲），这里才是权威状态：
#   Active: active (running) since Sat 2026-12-07 15:30:12 CST; 2h 3min ago
#   看 Loaded 行确认它是否 enabled（开机自启）

free -m                 # 内存与 swap，单位 MB
uptime                  # 负载均值：三个数字分别是 1/5/15 分钟
# load average: 0.12, 0.08, 0.05  → 长期高于 CPU 核数就说明在排队等 CPU
```

> 常见坑：`ps aux | grep node` 结果里永远有一行 `grep --color=auto node`，那是 grep 自己。用 `pgrep -af node` 可以避开，或者 `ps aux | grep [n]ode`。

## 五、端口：谁在监听，能不能连上

### 这是什么

IP 定位机器，端口定位机器上的哪个进程。`203.0.113.10:3000` 和 `203.0.113.10:80` 是同一台机器上两个完全不同的服务。

### 查看谁在监听

```bash
ss -lntp
# ss 解析 socket 统计（比老的 netstat 快）
#   -l 只看 LISTEN 状态的套接字（=正在监听，不接受已建立的连接干扰）
#   -n 数字显示，不把 80 反解成 http、不把 IP 反解成主机名（加了才不会被 DNS 卡住）
#   -t TCP  -p 显示占用它的进程名与 PID（要看到别的用户的进程需 sudo）
# 输出示例：
# State  Recv-Q Send-Q Local Address:Port  Peer Address:Port  Process
# LISTEN 0      4096   127.0.0.1:3000      0.0.0.0:*          users:(("node",pid=12345,1))
# LISTEN 0      511    0.0.0.0:80          0.0.0.0:*          users:(("nginx",pid=900,1))
```

**这张表要能一眼读出三件事**：`127.0.0.1:3000` 意味着只有本机能访问这个服务（正常，Nginx 反代它）；`0.0.0.0:80` 意味着所有网卡都在收；如果 3000 不在表里，说明你的服务根本没起来，别再去调防火墙了。

```bash
ss -lntp | grep :3000            # 只关心某个端口
lsof -i :3000                    # 另一种写法，还能看到 ESTABLISHED 连接
lsof -i :3000 -sTCP:LISTEN -P -n # 只看监听、不解析端口名与主机名
kill $(lsof -t -i:3000)          # 拿到占用 3000 的 PID 并杀掉（先确认那是你的进程）
```

### 从别处试探端口通不通

```bash
curl -v http://127.0.0.1:3000/          # 在服务器上自测上游是否活着
#   -v 打印请求头、响应头与连接过程，排障必带
curl -v --max-time 3 http://203.0.113.10/   # 从你电脑打公网入口

nc -vz 203.0.113.10 80
#   -v 显示结果  -z 只做端口探测不发数据
#   succeeded = 端口通；Connection refused = 到得了但没人监听
```

### 防火墙

```bash
sudo ufw status verbose
# Status: active
# 80/tcp                     ALLOW IN      # 已放行
# 22/tcp                     LIMIT IN

sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw allow OpenSSH        # 开新防火墙规则前先确认 22 已被允许，否则可能自锁
sudo ufw reload
```

> **云主机有两层防火墙**：服务器里的 `ufw`/`iptables`，和云厂商控制台上的「安全组」。哪一层没放行，端口就是不通，而 `ss -lntp` 显示一切正常。遇到「本机 curl 通、公网 curl 不通」，第一站去看安全组。

## 六、出问题先看哪里（本篇顺序）

| 现象 | 先看什么 | 大概率原因 |
|---|---|---|
| `ssh` 超时 | 云厂商安全组 → `sudo ufw status` | 22 端口没放行 |
| `ssh` 被拒绝（Permission denied） | `ssh -v` 看它试了哪把密钥 | 公钥没进 `authorized_keys`；或密钥文件权限过松 |
| `Permission denied (publickey)` 且自己确定密钥对 | `ls -ld ~/.ssh ~/.ssh/authorized_keys` | `.ssh` 需 700、`authorized_keys` 需 600，家目录不能被 others 可写 |
| 服务起不来 | `journalctl -u <服务名> -n 50` 或直接手动跑一次看报错 | 端口被占、配置写错、环境变量缺失 |
| `Address already in use` | `ss -lntp \| grep :3000` | 上一个进程没退干净 |
| 网页 403 | `namei -l <文件路径>` | 某一级目录缺 `x` |
| 公网访问不通但本机通 | 安全组 → `ss -lntp` 的地址是 `127.0.0.1` 还是 `0.0.0.0` | 服务只绑了回环，或 80 未放行 |

## 动手任务

1. 建出统一环境的目录骨架，并把属主设为 `deploy:deploy`、目录 `755`：

```bash
sudo mkdir -p /srv/daydayup/{releases,shared}
sudo chown -R deploy:deploy /srv/daydayup
sudo chmod 755 /srv/daydayup
```

2. 在 `/srv/daydayup/releases/20261207-1530/daydayup/` 下放一个 `index.html`（内容随意），用软链接把 `current` 指过去，再用 `python3 -m http.server` 临时对外看一眼，最后用 `curl` 验证它能被访问。验证完 `Ctrl+C` 停掉：

```bash
mkdir -p /srv/daydayup/releases/20261207-1530/daydayup
echo '<h1>daydayup 部署验证页</h1>' > /srv/daydayup/releases/20261207-1530/daydayup/index.html
ln -sfn /srv/daydayup/releases/20261207-1530 /srv/daydayup/current
#   -s 软链接  -f 已存在就覆盖（切版本就靠这个 -f）  -n 不把新链接建到旧目录里面去
cd /srv/daydayup/current && python3 -m http.server 8081 --bind 127.0.0.1
#   --bind 127.0.0.1 只监听本机，避免测试期间把目录结构裸奔到公网
#   8081 是本模块专门留给「临时验证」的端口；8080 留给后面的 daydayup-api，别混用
# 再开一个终端验证：curl -v http://127.0.0.1:8081/daydayup/
```

3. 开第二个终端，只用命令行完成：找出监听 8081 的进程 PID、看它属于哪个用户、然后终止它。三条命令分别用 `ss`、`ps -o`、`kill`。

4. 故意把 `/srv/daydayup/current` 的权限改成 `700`，重新起一次 `python3 -m http.server 8081 --bind 127.0.0.1`，用 `sudo -u www-data curl http://127.0.0.1:8081/daydayup/` 观察现象，再用 `namei -l` 定位并把权限修正回 `755`。

参考：[Ubuntu SSH 官方文档](https://help.ubuntu.com/community/SSH)、[Linux 文件权限（DigitalOcean）](https://www.digitalocean.com/community/tutorials/linux-permissions-basics-and-how-to-use-umask-on-a-vps)、[`namei` man page](https://man7.org/linux/man-pages/man1/namei.1.html)

下一篇进入 [网络基础常识](/backend-ops/03-network-basics)，把「域名到容器」这条链路讲透。
