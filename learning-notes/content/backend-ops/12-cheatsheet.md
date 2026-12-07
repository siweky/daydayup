---
title: "常用运维速查表：命令、配置模板与排障清单"
description: "浓缩全模块的高频命令：SSH、权限、端口、Nginx、Docker、compose、日志、磁盘、备份、发布回滚，以及一份可直接照敲的故障排查清单"
category: "backend-ops"
date: "2026-12-07"
---

> 这一页是「出事时直接打开照敲」用的。命令都对应统一实验环境（`/srv/daydayup`、`daydayup-web/api/db/redis`、Nginx 站点 `notes.example.com`）。细节原理见前面各篇，表里只留结论。

## 一、SSH 与登录

```bash
ssh daydayup                              # 依赖 ~/.ssh/config 里的 Host 别名
ssh -i ~/.ssh/daydayup -p 22 deploy@203.0.113.10
ssh-copy-id -i ~/.ssh/daydayup.pub deploy@203.0.113.10
ssh -v daydayup                           # 连不上第一步：看握手卡在哪
scp -r ./dist daydayup:/srv/daydayup/tmp/ # 传目录加 -r；-P 大写才是 scp 的端口参数
rsync -avz --delete ./dist/ daydayup:/srv/daydayup/releases/20261207-1530/
tmux new -A -s ops                        # 长任务放 tmux 里，断线不会中断部署
```

| 报错 | 原因 |
|---|---|
| `Connection timed out` | 安全组 / ufw / sshd 没起 |
| `Connection refused` | sshd 没监听或端口写错 |
| `Permission denied (publickey)` | 公钥没进 `authorized_keys` 或目录权限过松 |
| `REMOTE HOST IDENTIFICATION HAS CHANGED` | 服务器重装过。`ssh-keygen -R 203.0.113.10` 清掉旧指纹 |
| `bad permissions: ignore key` | 私钥文件权限太开放，`chmod 600 ~/.ssh/daydayup` |

## 二、文件与权限

```bash
namei -l /srv/daydayup/current/daydayup/index.html   # 403 第一命令：逐级权限
ls -ld /srv/daydayup/*                               # d 开头是目录；看的是各级本身
chmod 755 <dir>; chmod 644 <file>; chmod 600 .env    # 目录/文件/密钥标准三件套
chmod +x deploy.sh
chown -R deploy:www-data /srv/daydayup
sudo -u www-data head -c 1 /srv/daydayup/current/daydayup/index.html   # 用 nginx 身份验证可读
find /srv/daydayup -type d -exec chmod 750 {} +      # 只改目录
du -sh *; df -h; du -xh --max-depth=1 / | sort -rh | head
```

## 三、进程、端口、服务

```bash
ps aux | grep -E 'node|nginx'          # 注意结果里会混进 grep 自己
pgrep -af node
top -c / htop                          # c 显示完整命令行
free -m; uptime                        # 内存 / 1-5-15 分钟负载
ss -lntp                               # 谁在监听（比 netstat 快）
ss -lntp | grep :3000
lsof -i :3000 -sTCP:LISTEN -Pn
kill $(lsof -t -i:3000)

sudo systemctl status nginx --no-pager
sudo systemctl restart nginx           # 改配置用 reload，不要用 restart
sudo systemctl reload nginx
sudo systemctl enable --now docker
sudo systemctl list-units --type=service --state=failed    # 全机有没有失败的服务
```

## 四、网络连通性

```bash
dig +short notes.example.com
curl -v --max-time 3 https://notes.example.com/daydayup/
curl -sS -o /dev/null -w 'dns=%{time_namelookup} conn=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total}\n' <url>
nc -vz 203.0.113.10 443                # 端口探测
openssl s_client -servername notes.example.com -connect 203.0.113.10:443 </dev/null | head -20   # 证书详情
ip addr; ip route
sudo ufw status verbose; sudo ufw allow 443/tcp
sudo iptables -L -n -v | head -30
```

| curl 退出码 | 含义 |
|---|---|
| 6 | 域名解析失败（DNS） |
| 7 | 连不上（没人监听 / 被拒） |
| 28 | 超时（防火墙丢包 / 上游卡死） |
| 35 | TLS 握手失败（证书或协议） |
| 52 | 服务器返回空响应 |
| 60 | 证书校验不通过（常见证书链不全） |

## 五、Nginx

```bash
sudo nginx -t                          # 改完必跑
sudo nginx -T | grep -nE 'server_name|listen|location|root|alias'   # 看最终生效配置
sudo systemctl reload nginx
sudo tail -F /var/log/nginx/daydayup.error.log
sudo tail -F /var/log/nginx/daydayup.access.log | grep --line-buffered ' 50'
sudo logrotate -f /etc/logrotate.d/nginx
certbot certificates; certbot renew --dry-run
```

常用片段（完整版见第 05 篇）：

```nginx
location /api/ {
    proxy_pass http://daydayup_api;              # 不带 / = 原样转发；带 / = 替换掉前缀
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;  # 漏了会 Too many redirects
    proxy_connect_timeout 5s;
    proxy_read_timeout 60s;
}
location /api/stream/ { proxy_pass http://daydayup_api; proxy_buffering off; proxy_read_timeout 3600s; }
client_max_body_size 10m;                        # 413 就找它
try_files $uri $uri/ /daydayup/index.html;       # SPA/Nuxt 路由回退
```

| 状态码 | 先看 |
|---|---|
| 403 | `namei -l`；`index` 文件存在吗；error log 里 `is forbidden` |
| 404 | error log 里 `open() "...完整路径..." failed`；root/alias 斜杠 |
| 502 | error log `connect() failed (111)`；上游进程 |
| 504 | `upstream timed out (110)`；后端慢查询/死等外部接口 |
| 413 | `client_max_body_size` |
| 499 | 客户端提前断开，通常是后端太慢 |
| 503 | 限流触发 / 维护模式 `return 503` |

## 六、Docker 单容器

```bash
docker ps -a --format '{{.Names}}\t{{.Status}}\t{{.Ports}}'
docker logs --tail 100 --timestamps <c>          # 排障第一入口
docker logs -f --since 10m <c>
docker exec -it <c> sh
docker inspect -f '{{.State.Status}} exit={{.State.ExitCode}} oom={{.State.OOMKilled}}' <c>
docker inspect -f '{{json .NetworkSettings.Ports}}' <c>
docker inspect -f '{{json .Mounts}}' <c>
docker stats --no-stream
docker port <c>; docker top <c>
docker cp <c>:/app/.env ./env.bak
docker restart <c>; docker stop -t 10 <c>
docker system df; docker image prune -f; docker builder prune
docker volume ls; docker volume inspect daydayup_db_data
```

| 退出码 / 现象 | 含义 |
|---|---|
| `Exited (137)` | SIGKILL，多半 OOM。查 `journalctl -k` 与 `.State.OOMKilled` |
| `Exited (1)` | 应用自己抛异常，看 logs 最后几行 |
| `Exited (0)` 且秒退 | 主进程正常结束，容器使命完成 → CMD 不是前台进程 |
| `Restarting (1) ...` | 无限重启循环，`logs --tail 100` 必有线索 |
| `port is already allocated` | 宿主端口被占，`ss -lntp \| grep <port>` |
| `sh: executable file not found` | 镜像里没有 sh（distroless/scratch），换 `bash` 也不行就只能靠 logs |
| `no space left on device` | 磁盘满，见第八节 |

## 七、docker compose

```bash
docker compose config                    # 变量展开后的最终配置（排 env 问题第一命令）
docker compose up -d                     # 改了 image/env 必须用它，restart 不会重建
docker compose up -d --build             # 重新构建本地镜像
docker compose up -d --force-recreate web
docker compose pull && docker compose up -d
docker compose ps --all
docker compose logs -f --tail=100 api web
docker compose exec api bash
docker compose restart api               # 只重启，不应用新配置
docker compose stop / start / kill
docker compose down                      # 删容器和网络，保留卷
docker compose down --remove-orphans     # 顺带清掉文件里已删除但还在跑的遗留服务
docker compose down -v                   # ☠️ 连数据卷一起删，等于清空数据库
docker compose --profile ops run --rm backup
```

`WEB_TAG=1.4.3 docker compose up -d web` 是发布的标准动作，对应第 10 篇。

## 八、磁盘、内存与日志清理

```bash
df -h; df -i                                   # -i 检查 inode 耗尽（表现同样是 "No space left"）
sudo du -xh --max-depth=1 / | sort -rh | head -15
sudo du -sh /var/log/* /var/lib/docker
sudo journalctl --disk-usage; sudo journalctl --vacuum-size=200M
sudo truncate -s 0 $(docker inspect -f '{{.LogPath}}' daydayup-web)   # 别用 rm，删了空间也不释放
docker system prune                            # 谨慎；不要顺手加 -a --volumes
find /srv/daydayup/releases -maxdepth 1 -mtime +30 -type d
free -m; swapon --show
ps aux --sort=-%mem | head -10                 # 谁最吃内存
docker update --memory 512m --memory-swap 768m daydayup-web
```

## 九、日志检索

```bash
grep -n -i -E 'error|fatal|panic' file
grep -C 5 'upstream timed out' /var/log/nginx/daydayup.error.log
zgrep -E ' 50[24] ' /var/log/nginx/daydayup.access.log.3.gz      # 搜压缩历史
tail -F access.log | grep --line-buffered ' 502 '
# 按分钟统计错误量，定位故障起点
sudo grep ' 502 ' /var/log/nginx/daydayup.access.log | cut -d'[' -f2 | cut -d: -f1-3 | sort | uniq -c
# 状态码分布
sudo tail -10000 /var/log/nginx/daydayup.access.log | awk '{print $9}' | sort | uniq -c | sort -rn
sudo journalctl -u nginx --since "10 min ago" --no-pager
sudo journalctl -k --since "-1h" | grep -i -E 'oom|killed process'
sudo journalctl -b -1 | tail -50               # 上一次开机（服务器无故重启时看）
```

## 十、备份与恢复

```bash
# Postgres
docker exec daydayup-db pg_dump -U daydayup -Fc daydayup > /srv/daydayup/backups/db-$(date +%F).dump
docker exec -i daydayup-db pg_restore -U daydayup --clean --create --no-owner < /srv/daydayup/backups/db-2026-12-07.dump
# Redis
docker exec daydayup-redis redis-cli BGSAVE && docker cp daydayup-redis:/data/dump.rdb ./dump-$(date +%F).rdb
# 整站配置（不含数据卷）
tar czf daydayup-conf-$(date +%F).tar.gz -C /srv daydayup/docker-compose.yml daydayup/.env /etc/nginx/sites-available/daydayup
# 传离机（备份在同一块盘上等于没有备份）
scp daydayup-conf-2026-12-07.tar.gz user@backup-host:/backups/
ls -lh /srv/daydayup/backups/                  # 0 字节的备份不是备份
```

## 十一、发布与回滚

```bash
# 静态路线
readlink /srv/daydayup/current                                   # 先看现版本
ln -sfn /srv/daydayup/releases/20261207-1530 /srv/daydayup/current
ln -sfn /srv/daydayup/releases/20261201-0910 /srv/daydayup/current   # 回滚

# 容器路线
docker pull ghcr.io/siweky/daydayup-web:1.4.3
WEB_TAG=1.4.3 docker compose up -d web
WEB_TAG=1.4.2 docker compose up -d web                             # 回滚
docker inspect -f '{{.Config.Image}}' daydayup-web                 # 确认现在跑的是哪个

# 一键脚本（第 10 篇）
/srv/daydayup/deploy.sh static 20261207-1530
/srv/daydayup/deploy.sh container 1.4.3

# 维护模式：只拦接口，静态继续服务
#   在 location /api/ 里临时加 `return 503;` → nginx -t && systemctl reload nginx
```

## 十二、上线后 60 秒验证

```bash
curl -sI https://notes.example.com/daydayup/ | head -3
curl -s https://notes.example.com/api/health
docker compose ps --format '{{.Name}}\t{{.Status}}'
sudo tail -20 /var/log/nginx/daydayup.error.log
readlink /srv/daydayup/current
df -h / | tail -1
```

## 十三、故障排查顺序（照抄执行）

1. **界定问题**：什么时候开始？影响哪些 URL？所有人还是只有你？
2. `df -h` + `free -m` + `uptime` —— 30 秒排除资源类原因。
3. `curl -sI <url>` 拿准确状态码，别信浏览器的弹窗。
4. **请求到 Nginx 了吗**：`sudo tail access.log`。没有 → 问题在 DNS / 安全组 / 证书（第 03 篇），不是你的代码。
5. 到 Nginx 了 → 看 `error.log` 对应时间的行，抄出 `upstream:` 地址。
6. `curl -v <upstream>` 单独验证 Nginx→上游这一段。
7. 不通 → `docker compose ps` / `docker logs --tail 100` / `docker inspect` 的 State。
8. 通但结果不对 → 是应用逻辑，看应用日志里的 ERROR/WARN。
9. 偶发 → 看是否绑定某个实例 / 某个时间点 / 慢查询 / 时钟不同步。
10. **修完之前不要重启**。先把日志输出复制进工单。

## 十四、把自己常用的写成 shell 别名

```bash
# 追加到 ~/.bashrc，然后 source ~/.bashrc
alias dps='docker ps --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"'
alias dlogs='docker logs --tail 100 --timestamps'
alias dstat='docker stats --no-stream'
alias ports='ss -lntp'
alias nginxlog='sudo tail -F /var/log/nginx/daydayup.error.log'
alias ncheck='sudo nginx -t && sudo systemctl reload nginx'
alias up='cd /srv/daydayup && docker compose'
alias big='du -sh * | sort -rh | head -15'
alias disk='df -h --total | grep -v tmpfs'
alias who502='sudo grep -c " 502 " /var/log/nginx/daydayup.access.log'
```

## 十五、三条最省钱的习惯

1. **改配置先跑校验**：`nginx -t`、`docker compose config`、`bash -n deploy.sh`。三个命令各不到一秒，能挡掉八成的「上线后立刻炸」。
2. **带 `--no-pager`、`--tail`、`--since`**：`journalctl` 不加过滤会打几万行，`docker logs` 不加 `--tail` 会刷爆终端。学会限制输出量比学会更多命令更有用。
3. **给每条命令想好「怎么撤销」**：`ln -sfn` 可撤销、`docker compose down` 可重建、`down -v` 和 `prune --volumes` 不可撤销、`rm -rf` 不可撤销、`chmod -R 755 /` 不可撤销。生产上敲命令前先分类，不可撤销的那一类要么先备份要么找人确认。

## 动手任务

1. 把这一页复制成你自己的 `ops-cheatsheet.md`，删掉你已经完全记住的行，补上你踩过的坑对应的那几行——一周后这份表会只剩你真正需要的部分。
2. 从本表第十二节开始，给当前线上环境做一次完整体检，把每一项的实际输出记进笔记。
3. 配好第十四节的别名，并在下次遇到 502 时用第十三节的顺序走一遍，把实际耗时记录下来（目标：10 分钟内定性）。
4. 给 `deploy.sh` 增加一条 `rollback` 子命令（`deploy.sh rollback` 直接切回上一版本），补进你的速查表第十一节。

参考：[command-line-fu](https://www.commandlinefu.com/commands/browse)、[Overthewire Bandit（Linux 命令练习）](https://overthewire.org/wargames/bandit/)、[Docker CLI 参考](https://docs.docker.com/reference/)、[curl 退出码表](https://curl.se/docs/manpage.html#EXIT Codes)

回到 [学习路线总览](/backend-ops/01-roadmap) 检查你的阶段验收是否全部达成。
