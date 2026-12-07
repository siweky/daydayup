# 学习笔记站（Nuxt Content）

基于 Nuxt 4 + @nuxt/content v3 + Nitro 的个人学习笔记站，内容按「个人笔记 / Nuxt / Nitro / Python / AI Agent / 后端与运维」六个分类组织，全部为 Markdown 文档。更多用法见 [Nuxt Content 文档](https://content.nuxt.com)。

## 安装依赖

```bash
# npm
npm install

# pnpm
pnpm install

# yarn
yarn install

# bun
bun install
```

## 启动开发服务器

在 `http://localhost:3000/daydayup/` 启动开发服务器（站点配置了 `/daydayup/` 作为 baseURL）：

```bash
# npm
npm run dev

# pnpm
pnpm dev

# yarn
yarn dev

# bun
bun run dev
```

## 生产构建

构建生产环境产物：

```bash
# npm
npm run build

# pnpm
pnpm build

# yarn
yarn build

# bun
bun run build
```

本地预览构建产物：

```bash
# npm
npm run preview

# pnpm
pnpm preview

# yarn
yarn preview

# bun
bun run preview
```

更多部署方式见 [Nuxt 部署文档](https://nuxt.com/docs/getting-started/deployment)。

## 新增一篇笔记

把 `.md` 文件放进 `content/<分类>/`，frontmatter 至少需要 `title`、`description`、`category`、`date`；正文从 `##` 开始（详情页会用它生成目录）。

新增一个分类需要同步改这些地方（以 `backend-ops` 为例，目录用 kebab-case，集合键用 camelCase）：

1. `content.config.ts` — 新增集合，如 `backendOps: { type: 'page', source: 'backend-ops/**' }`
2. `app/pages/<分类>.vue` — 模块首页，用 `queryCollection('<集合键>')` 列出文章
3. `app/components/AppNavBar.vue` — `navLinks` 加一项
4. `app/pages/index.vue` — 统计数、`allArticles` 合并、分类卡片各加一处
5. `app/pages/[...slug].vue` — `collectionKeyMap`、两处分类中文名映射、`queryCollection` 的类型联合
6. `app/components/ArticleCard.vue` — `getCategoryLabel` 的中文标签
7. `app/assets/css/main.css` — `.stat-*`、`.cat-*`、`.card-badge.badge-<分类>` 三组配色（含 `html.dark` 变体）
8. `app/pages/manage.vue` — `categories` 选项与 `getCategoryIcon`
9. `server/api/files.get.ts` 与 `server/api/upload.post.ts` — 分类白名单
10. `README.md`、`content/index.md`、`nuxt.config.ts` 的分类数量与描述文案
