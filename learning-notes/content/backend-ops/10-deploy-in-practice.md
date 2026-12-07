---
title: "部署实战：从本地构建到服务器上线与回滚"
description: "以本站为例走通完整链路：本地构建、推送镜像、服务器拉取、软链切换、健康检查、失败自动回滚，附可直接使用的 deploy.sh 与上线检查清单"
category: "backend-ops"
date: "2026-12-07"
---

## 一、先选路线：你的项目到底怎么上线

本站的特殊性在于：`npx nuxi generate` 出来的是一堆静态 HTML（现在就是这么部署到 GitHub Pages 的）。所以有两条路：

| | 路线 A：静态托管 | 路线 B：容器 SSR |
|---|---|---|
| 构建产物 | `.output/public` 一堆文件 | 一个 Docker 镜像 |
| 服务器要跑什么 | 只要 Nginx | Nginx + Node 容器 |
| 内存占用 | ≈0（Nginx 本身几十 MB） | 150–400MB |
| `server/api/*.ts` 接口 | ❌ 不工作 | ✅ 工作 |
| SEO/首屏 | 已是预渲染，很好 | SSR，也很好 |
| 回滚方式 | 切软链，秒级 | 换镜像 tag，秒级 |
| 适合 | 纯文档站、博客、营销页 | 需要服务端接口、运行时配置、鉴权 |

**决策规则**：不需要运行时接口 → 路线 A；需要 → 路线 B。两者共用同一套「目录 + 软链」或「镜像 + tag」的版本化思路，本篇都走一遍。本站真实情况是 A，但随着 `manage` 上传、书签接口变复杂，迟早要迁到 B——所以两条都值得会。

## 二、路线 A：静态产物 + 软链发布

### 目录布局（第 02 篇已经建好）

```text
/srv/daydayup/
├── current -> /srv/daydayup/releases/20261207-1530   # Nginx root 指向这里，永不改配置
├── releases/
│   ├── 20261207-1530/     # 本次
│   ├── 20261201-0910/     # 上次（回滚目标）
│   └── 20251128-2210/     # 再上次
├── shared/uploads/        # 跨版本共享，不随发布替换
└── deploy.sh
```

**为什么用软链而不是直接覆盖目录**：覆盖是有过程的——删一半、传一半时用户访问到的是残缺站点；软链切换是一次原子操作，`ln -sfn` 执行前后各是一个完整版本。这就是「秒级回滚」的全部秘密。

### 本地构建并上传

```bash
# 在你自己的电脑上（项目 learning-notes 目录）
cd /f/study/daydayup/learning-notes
npx nuxi generate                 # 产出 .output/public/daydayup/（baseURL=/daydayup/）

# 用带时间戳的目录名，别用 "new"、"latest" 这种会重复的名字
REL=$(date +%Y%m%d-%H%M)
ssh deploy@203.0.113.10 "mkdir -p /srv/daydayup/releases/$REL"

rsync -avz --delete .output/public/ deploy@203.0.113.10:/srv/daydayup/releases/$REL/
#   -a 归档（保留权限/时间/软链）  -v 显示细节  -z 传输时压缩
#   --delete 删除目标目录里源端没有的文件（保证是干净的一份，而不是新旧混合）
#   末尾斜杠很重要：`public/` = 传目录内容；`public` = 传目录本身，会多套一层
```

> 没有 rsync（Windows 原生 PowerShell）时用 scp 兜底：`scp -r .output/public/* deploy@203.0.113.10:/srv/daydayup/releases/$REL/`。缺点是 `--delete` 语义没有，且断点续传差。

### 切换与回滚

```bash
ssh deploy@203.0.113.10
cd /srv/daydayup
readlink current                       # 先看现在是谁：/srv/daydayup/releases/20261201-0910

ln -sfn /srv/daydayup/releases/20261207-1530 current
#   -s 软链接  -f 已存在则覆盖  -n 不把链接建到目标目录内部（切软链必带）

curl -sI http://127.0.0.1/daydayup/ -H 'Host: notes.example.com' | head -1   # HTTP/1.1 200

# 回滚（一行，无需重新构建）
ln -sfn /srv/daydayup/releases/20261201-0910 current
```

Nginx 侧什么都不用改，因为 `root /srv/daydayup/current;` 是不变的路径。

## 三、路线 B：容器发布

镜像版本就是发布版本，一次发布 = 换 tag 重启：

```bash
# 本地或 CI 里构建并推送
docker build -t ghcr.io/siweky/daydayup-web:1.4.3 -t ghcr.io/siweky/daydayup-web:latest .
docker push ghcr.io/siweky/daydayup-web:1.4.3
docker push ghcr.io/siweky/daydayup-web:latest

# 服务器上：只改环境变量，不动 compose 文件
cd /srv/daydayup
WEB_TAG=1.4.3 docker compose up -d web
#   compose 检测到 image 变化 → 只重建 web 容器，db/redis 完全不动、数据不受影响

docker compose ps web
docker logs --tail 50 daydayup-web
```

回滚：

```bash
WEB_TAG=1.4.2 docker compose up -d web      # 秒级切回旧镜像
docker image prune -f                        # 顺手清掉悬空层（不要 prune -a）
```

> **不要只用 `latest`**。当你所有版本都叫 latest，回滚就只能重新构建上一次的代码——而那时你已经在排障了。正确做法：每次发布推一个具体版本号 tag，`latest` 只是附加标签。第 09 篇 compose 里 `${WEB_TAG:-1.4.2}` 的写法就是为这个准备的。

## 四、一条命令完成上线：deploy.sh

把上面所有步骤固化成脚本，并且**内置健康检查 + 失败自动回滚**——这是「敢按回车」的关键。

```bash
#!/usr/bin/env bash
# 文件：/srv/daydayup/deploy.sh
# 用法：./deploy.sh static 20261207-1530   |   ./deploy.sh container 1.4.3
set -euo pipefail
#   -e 任一命令失败立即退出   -u 用到未定义变量即报错   -o pipefail 管道里任一环失败都算失败
#   三件套是脚本安全的基础，不写的话「失败了但继续跑」最可怕

MODE="${1:?缺少模式，用法: deploy.sh static|container <版本>}"
VER="${2:?缺少版本号}"
BASE=/srv/daydayup
KEEP=5                                  # 保留最近 5 个版本用于回滚
URL=https://notes.example.com/daydayup/
API=https://notes.example.com/api/health
LOG=/srv/daydayup/deploy.log

log() { echo "[$(date '+%F %T')] $*" | tee -a "$LOG"; }

health_check() {
  local ok=1
  for i in 1 2 3 4 5; do
    # 每 3 秒探一次，共 15 秒容忍冷启动
    if curl -fsS --max-time 5 -o /dev/null "$URL" && curl -fsS --max-time 5 -o /dev/null "$API"; then
      ok=0; break
    fi
    log "  健康检查第 $i 次未通过，3 秒后重试"
    sleep 3
  done
  return $ok
}

rollback() {
  log "健康检查失败，开始回滚"
  if [ "$MODE" = static ]; then
    ln -sfn "$PREV" "$BASE/current"
    log "  已把 current 指回 $PREV"
  else
    WEB_TAG="$PREV" docker compose -f "$BASE/docker-compose.yml" up -d web
    log "  已把 web 镜像切回 $PREV"
  fi
  health_check || log "  ⚠️ 回滚后健康检查仍失败，需要人工介入"
  exit 1
}

cd "$BASE"

if [ "$MODE" = static ]; then
  TARGET="$BASE/releases/$VER"
  [ -d "$TARGET" ] || { log "目标目录不存在: $TARGET"; exit 1; }
  [ -f "$TARGET/daydayup/index.html" ] || { log "产物不完整，缺少 index.html"; exit 1; }
  # 记录上一个版本，供回滚使用
  PREV="$(readlink "$BASE/current" || echo "$BASE/releases/$VER")"
  ln -sfn "$TARGET" "$BASE/current"
  log "静态发布完成，current -> $TARGET（上一版 $PREV）"
else
  PREV="$(docker inspect -f '{{.Config.Image}}' daydayup-web 2>/dev/null | awk -F: '{print $NF}' || echo none)"
  log "当前 web 镜像版本：$PREV"
  docker pull "ghcr.io/siweky/daydayup-web:$VER"
  WEB_TAG="$VER" docker compose up -d web
  log "容器发布完成，web -> $VER"
fi

if health_check; then
  log "健康检查通过，发布成功 🎉"
else
  rollback
fi

# 清理过旧版本（只删 static 模式下的目录，容器模式交给 image prune）
if [ "$MODE" = static ]; then
  ls -1dt "$BASE"/releases/*/ 2>/dev/null | tail -n +$((KEEP+1)) | while read -r d; do
    rm -rf "$d" && log "  清理旧版本 $d"
  done
fi
```

```bash
chmod +x /srv/daydayup/deploy.sh
# 先演练：故意传一个不存在的版本，确认脚本会拒绝而不是把站点切坏
./deploy.sh static 20261399-0000     # 目标目录不存在: ... → 退出 1，current 未动
./deploy.sh static 20261207-1530
```

> 脚本里三个安全设计值得抄走：① 发布前先断言产物存在（`index.html` 在不在）；② `PREV` 在切换**之前**记录，否则切完就不知道自己从哪来了；③ 回滚之后**再跑一次健康检查**，别假设回滚一定成功。

## 五、接进 GitHub Actions（可选但推荐）

本站已有 `.github/workflows/deploy.yml` 走 GitHub Pages。要改成自己的服务器，加一个 job 即可：

```yaml
# 追加到 .github/workflows/deploy.yml
  deploy-server:
    needs: build
    if: github.ref == 'refs/heads/master'
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: 配置 SSH 私钥
        run: |
          mkdir -p ~/.ssh
          echo "${{ secrets.DEPLOY_SSH_KEY }}" > ~/.ssh/id_ed25519
          chmod 600 ~/.ssh/id_ed25519
          ssh-keyscan -H 203.0.113.10 >> ~/.ssh/known_hosts
          # ssh-keyscan 把服务器指纹写进去，否则 CI 首次连接会因为交互确认而卡住

      - name: 构建静态产物
        run: |
          npm ci
          npx nuxi generate
        working-directory: learning-notes

      - name: 上传并切换版本
        run: |
          REL=$(date -u +%Y%m%d-%H%M)
          ssh -i ~/.ssh/id_ed25519 deploy@203.0.113.10 "mkdir -p /srv/daydayup/releases/$REL"
          rsync -avz --delete learning-notes/.output/public/ \
            deploy@203.0.113.10:/srv/daydayup/releases/$REL/
          ssh -i ~/.ssh/id_ed25519 deploy@203.0.113.10 \
            "/srv/daydayup/deploy.sh static $REL"
```

> **CI 部署最容易把自己锁在门外**的地方：GitHub Secrets 里放的是私钥，服务器 `authorized_keys` 里放的是对应公钥。名字要一一对应，且 `chmod 600` 私钥，否则报 `Permissions 0644 for ... are too open`。

## 六、数据库迁移与「不可回滚」的部分

代码回滚是切软链/换 tag，但**数据库不会因为你的软链而倒退**。这是所有部署里唯一真正危险的地方。

规则：

1. **迁移要向后兼容**。加字段先 `ADD COLUMN ... NULL`，别在同一次发布里改名或删除字段。旧代码 + 新库要还能跑，回滚才安全。
2. **先备份再迁移**：

```bash
docker exec daydayup-db pg_dump -U daydayup -Fc daydayup > /srv/daydayup/backups/pre-1.4.3-$(date +%F).dump
#   -Fc 自定义压缩格式，只支持 pg_restore 恢复，但可以选择性恢复、体积最小
docker exec daydayup-db pg_isready -U daydayup            # 顺手确认库活着
ls -lh /srv/daydayup/backups/                             # 检查体积不是 0（0 字节的备份等于没备份）
```

恢复演练（**没演练过的备份不算备份**）：

```bash
docker exec -i daydayup-db pg_restore -U daydayup -d daydayup_restore_test --clean --create --no-owner < /srv/daydayup/backups/pre-1.4.3-2026-12-07.dump
#   -i 从 stdin 读  --create 先建库  --no-owner 不还原原始属主（跨环境时避免权限错误）
```

3. **发布顺序**：先跑迁移（向后兼容）→ 再切代码 → 观察 → 最后才做破坏性清理（删旧字段），并且和代码发布分开两次。

## 七、上线检查清单

发布前：

- [ ] 本地 `npm run build` / `npx nuxi generate` 干净通过（不是「上次成功过」）
- [ ] 数据库已备份，且这份备份在别的地方存在过（不是只躺在同一块盘）
- [ ] `.env` 里新增的变量已经在服务器上补齐（`diff <(grep -oP '^[A-Z_]+' .env.example | sort) <(grep -oP '^[A-Z_]+' .env | sort)`）
- [ ] 新域名/新端口是否需要在云安全组放行

发布后，按这个顺序验证（每一步都能单独失败，别跳）：

- [ ] `docker compose ps` 全部 `Up (healthy)`，没有 `Restarting`
- [ ] `curl -sI https://notes.example.com/daydayup/` 返回 200
- [ ] `curl -s https://notes.example.com/api/health` 返回预期的 JSON
- [ ] 静态资源没有 404：`curl -s https://notes.example.com/daydayup/ | grep -o '/daydayup/_nuxt/[^"]*' | head -3 | while read -r p; do curl -sI -o /dev/null -w "%{http_code} $p\n" "https://notes.example.com$p"; done`
- [ ] Nginx error log 最近 5 分钟无新增：`sudo tail -20 /var/log/nginx/daydayup.error.log`
- [ ] 真实浏览器打开主流程（不是只看首页）：登录、翻页、上传
- [ ] `readlink /srv/daydayup/current` 或 `docker inspect -f '{{.Config.Image}}' daydayup-web` 确实指向新版本

## 八、出问题先看哪里

| 现象 | 先看 | 说明 |
|---|---|---|
| 发布后完全打不开 | `readlink current` / `docker compose ps` | 切到了不存在的目录，或容器没起 |
| 页面样式全丢、资源 404 | 产物里有没有那层 `daydayup/` | `baseURL` 与 Nginx `root`/`alias` 没对上（第 05 篇） |
| 旧内容还在 | 浏览器/CDN 缓存 | 用 `curl -sI -H 'Cache-Control: no-cache'` 绕过看真相；HTML 缓存头没关 |
| 新页面 500，旧页面正常 | 迁移有没有跑 | 代码期望新字段而库里没有 |
| 回滚后仍然坏 | 数据库是否也被回滚 | 回滚只救代码，不救 schema；看第六节 |
| 部署脚本卡住不动 | 健康检查的 URL 是不是需要鉴权 | `curl -f` 对 401 会失败，导致误判 |
| 发布成功但几分钟后再访问变慢 | 服务冷启动 / JIT 预热 | 首次请求要编译，考虑发完后自动预热一次首页 |

## 动手任务

1. 用路线 A 把本站真实发布一次到自己服务器：建目录、`npx nuxi generate`、rsync 两个不同版本（改一下首页文字），用软链来回切，记录每次切换耗时。
2. 把第四节的 `deploy.sh` 落到服务器，并**故意制造一次失败发布**：把某个版本的 `index.html` 删掉后跑脚本，确认它在前置断言处退出且 `current` 没被动；再制造一次「切换后健康检查失败」，确认自动回滚真的把 `current` 指回去了。
3. 用路线 B 走一遍容器发布：改 `WEB_TAG` 起 1.4.2 和 1.4.3，观察 `docker compose up -d web` 时哪些容器被重建、哪些没有。
4. 做一次数据库备份 + 恢复演练，把恢复耗时和验证 SQL 记进笔记。
5. 写一份属于你自己的「上线检查清单」（第七节为模板），下次发布前逐条打勾，并在这里补一条你的实际踩坑记录。

参考：[Nuxt 部署指南](https://nuxt.com/docs/getting-started/deployment)、[GitHub Actions 部署到自有服务器](https://docs.github.com/en/actions/deployment/deploying-to-your-cloud-provider)、[pg_dump / pg_restore 文档](https://www.postgresql.org/docs/current/app-pgdump.html)

下一篇系统讲排障：[日志与故障排查](/backend-ops/11-logging-and-troubleshooting)。
