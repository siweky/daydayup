<script setup lang="ts">
const { data: articles } = await useAsyncData('backend-ops-page', () =>
  queryCollection('backendOps').all()
)

// 文件名以 01~12 开头，按 path 排序即可得到路线顺序
const sortedArticles = computed(() =>
  [...(articles.value || [])].sort((a, b) =>
    String(a.path || '').localeCompare(String(b.path || ''))
  )
)

// 模块首页直接给出学习路线，点击阶段可跳到对应文章
const phases = [
  {
    no: '01',
    title: '敢上服务器',
    period: '第 1–2 周',
    goal: '配好密钥登录，看懂目录与权限，能用命令行确认「进程活着、端口在听」',
    links: [
      { label: '学习路线总览', to: '/backend-ops/01-roadmap' },
      { label: 'Linux 基础', to: '/backend-ops/02-linux-basics' },
    ],
  },
  {
    no: '02',
    title: '看懂请求链路',
    period: '第 3 周',
    goal: 'DNS、端口、正/反向代理与一次 HTTPS 请求的七步旅程，能指出断点在哪一层',
    links: [
      { label: '网络基础常识', to: '/backend-ops/03-network-basics' },
    ],
  },
  {
    no: '03',
    title: '拿下 Nginx',
    period: '第 4–5 周',
    goal: '静态托管 + 反向代理 + HTTPS，看懂 access/error log，分清 502 与 504',
    links: [
      { label: '安装与配置结构', to: '/backend-ops/04-nginx-setup' },
      { label: '静态与反向代理', to: '/backend-ops/05-nginx-static-and-proxy' },
      { label: '日志与状态码排查', to: '/backend-ops/06-nginx-logs-and-errors' },
    ],
  },
  {
    no: '04',
    title: '拿下 Docker',
    period: '第 6–8 周',
    goal: '分清镜像与容器，会写多阶段 Dockerfile，理解数据卷与端口映射的四个方向',
    links: [
      { label: '核心概念与命令', to: '/backend-ops/07-docker-commands' },
      { label: 'Dockerfile 与卷', to: '/backend-ops/08-dockerfile-and-volumes' },
    ],
  },
  {
    no: '05',
    title: '编排与上线',
    period: '第 9–10 周',
    goal: '一次 up -d 起四个服务，走通「构建 → 推送 → 切换 → 健康检查 → 自动回滚」',
    links: [
      { label: 'docker-compose 编排', to: '/backend-ops/09-docker-compose' },
      { label: '部署实战与回滚', to: '/backend-ops/10-deploy-in-practice' },
    ],
  },
  {
    no: '06',
    title: '会排障',
    period: '持续',
    goal: '掌握日志分级与检索，建立自己的故障排查顺序与速查表',
    links: [
      { label: '日志与故障排查', to: '/backend-ops/11-logging-and-troubleshooting' },
      { label: '运维速查表', to: '/backend-ops/12-cheatsheet' },
    ],
  },
]

const skillGroups = [
  {
    tag: '直接复用',
    desc: 'HTTP 与状态码 / .env 与环境变量 / 构建产物与版本 / CI 思路 / 浏览器 Network 面板的排障直觉',
    tone: 'reuse',
  },
  {
    tag: '重点补齐',
    desc: 'SSH 与权限模型 / DNS 与端口 / Nginx 配置与日志 / 镜像分层与 Dockerfile / 数据卷与备份 / 回滚设计',
    tone: 'learn',
  },
  {
    tag: '暂缓深入',
    desc: 'Kubernetes 与 Service Mesh / 内核网络栈 / 分布式存储 / 大规模可观测性 —— 单机四容器阶段用不上',
    tone: 'defer',
  },
]
</script>

<template>
  <div class="container page-container">
    <div class="page-header">
      <h1>后端与运维学习模块</h1>
      <p>面向零基础前端工程师：从「不敢登服务器」到「独立部署、看容器状态、排查线上问题」</p>
    </div>

    <ClientOnly>
      <!-- 学习路线 -->
      <section class="roadmap-block">
        <h2 class="section-title">学习路线</h2>
        <div class="phase-list">
          <div v-for="phase in phases" :key="phase.no" class="phase-card">
            <div class="phase-head">
              <span class="phase-no">{{ phase.no }}</span>
              <div>
                <h3>{{ phase.title }}</h3>
                <span class="phase-period">{{ phase.period }}</span>
              </div>
            </div>
            <p class="phase-goal">{{ phase.goal }}</p>
            <div class="phase-links">
              <NuxtLink v-for="link in phase.links" :key="link.to" :to="link.to">
                {{ link.label }}
              </NuxtLink>
            </div>
          </div>
        </div>
      </section>

      <!-- 统一实验环境 -->
      <section class="env-block">
        <h2 class="section-title">全系列共用的实验环境</h2>
        <div class="env-grid">
          <div class="env-card">
            <span class="env-label">服务器</span>
            <p>Ubuntu 22.04 · <code>203.0.113.10</code> · <code>notes.example.com</code> · 用户 <code>deploy</code></p>
          </div>
          <div class="env-card">
            <span class="env-label">目录</span>
            <p><code>/srv/daydayup</code> · <code>current</code> 软链指向 <code>releases/&lt;时间戳&gt;</code></p>
          </div>
          <div class="env-card">
            <span class="env-label">容器</span>
            <p><code>daydayup-web</code> :3000 · <code>daydayup-api</code> :8080 · <code>daydayup-db</code> :5432 · <code>daydayup-redis</code> :6379</p>
          </div>
          <div class="env-card">
            <span class="env-label">入口约定</span>
            <p>只有 Nginx 对外监听 80/443，其余服务只绑 <code>127.0.0.1</code> 或不映射端口</p>
          </div>
        </div>
        <p class="env-hint">
          完整字段见 <NuxtLink to="/backend-ops/01-roadmap">《学习路线总览》</NuxtLink>，
          所有命令示例都基于这套环境，容器名与端口在各篇之间保持一致。
        </p>
      </section>

      <!-- 必要技能速览 -->
      <section class="skills-block">
        <h2 class="section-title">该学什么、什么先不学</h2>
        <div class="skills-grid">
          <div v-for="group in skillGroups" :key="group.tag" class="skill-card" :class="'tone-' + group.tone">
            <span class="skill-tag">{{ group.tag }}</span>
            <p>{{ group.desc }}</p>
          </div>
        </div>
        <p class="skills-hint">
          阶段目标与验收标准见 <NuxtLink to="/backend-ops/01-roadmap">《学习路线总览》</NuxtLink>，
          日常直接查命令请打开 <NuxtLink to="/backend-ops/12-cheatsheet">《常用运维速查表》</NuxtLink>。
        </p>
      </section>

      <!-- 全部文档 -->
      <h2 class="section-title">全部文档（按路线顺序）</h2>
      <div v-if="sortedArticles.length > 0" class="articles-grid">
        <ArticleCard
          v-for="article in sortedArticles"
          :key="article.path"
          :title="article.title || '无标题'"
          :description="article.description || article.seo?.description || ''"
          :path="article.path || '/'"
          category="backend-ops"
          :date="article.date || ''"
        />
      </div>
      <a-empty v-else description="暂无文档，请在 content/backend-ops 目录中添加 Markdown 文件" />

      <template #fallback>
        <div class="empty-state"><div class="loading-spinner"></div><p>加载中...</p></div>
      </template>
    </ClientOnly>
  </div>
</template>

<style scoped>
.roadmap-block,
.skills-block {
  margin-bottom: 0.5rem;
}

.phase-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 1rem;
}

.phase-card {
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-left: 3px solid var(--accent);
  border-radius: var(--radius-md);
  padding: 1.125rem 1.25rem;
  box-shadow: var(--shadow-sm);
  transition: all var(--transition);
}

.phase-card:hover {
  box-shadow: var(--shadow-md);
  transform: translateY(-2px);
}

.phase-head {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.phase-no {
  font-size: 1.5rem;
  font-weight: 800;
  line-height: 1;
  color: var(--accent);
  opacity: 0.75;
}

.phase-head h3 {
  margin: 0;
  font-size: 1rem;
  font-weight: 700;
}

.phase-period {
  font-size: 0.75rem;
  color: var(--text-muted);
}

.phase-goal {
  margin: 0.75rem 0;
  font-size: 0.85rem;
  line-height: 1.6;
  color: var(--text-secondary);
}

.phase-links {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
}

.phase-links a {
  font-size: 0.75rem;
  padding: 0.2rem 0.55rem;
  border-radius: var(--radius-sm);
  background: var(--accent-light);
  color: var(--accent);
  text-decoration: none;
  border: 1px solid var(--border);
}

.phase-links a:hover {
  border-color: var(--accent);
}

.env-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 1rem;
}

.env-card {
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 0.875rem 1.125rem;
}

.env-label {
  display: inline-block;
  font-size: 0.75rem;
  font-weight: 700;
  padding: 0.15rem 0.5rem;
  border-radius: var(--radius-sm);
  background: rgba(13, 148, 136, 0.12);
  color: #0d9488;
}

html.dark .env-label {
  color: #2dd4bf;
}

.env-card p {
  margin: 0.5rem 0 0;
  font-size: 0.82rem;
  line-height: 1.65;
  color: var(--text-secondary);
}

.env-card code {
  font-size: 0.78rem;
  padding: 0.05rem 0.28rem;
  border-radius: 3px;
  background: var(--bg-code);
}

.env-hint {
  font-size: 0.85rem;
  color: var(--text-muted);
  margin: 0.75rem 0 0;
}

.env-hint a {
  color: var(--accent);
}

.skills-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 1rem;
}

.skill-card {
  background: var(--bg-card);
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  padding: 1rem 1.125rem;
}

.skill-card p {
  margin: 0.5rem 0 0;
  font-size: 0.85rem;
  line-height: 1.6;
  color: var(--text-secondary);
}

.skill-tag {
  display: inline-block;
  font-size: 0.75rem;
  font-weight: 700;
  padding: 0.15rem 0.5rem;
  border-radius: var(--radius-sm);
}

.tone-reuse .skill-tag { background: rgba(5, 150, 105, 0.12); color: #059669; }
.tone-learn .skill-tag { background: rgba(79, 70, 229, 0.12); color: var(--accent); }
.tone-defer .skill-tag { background: rgba(156, 163, 175, 0.15); color: var(--text-muted); }

.skills-hint {
  font-size: 0.85rem;
  color: var(--text-muted);
  margin: 0.75rem 0 0;
}

.skills-hint a {
  color: var(--accent);
}

@media (max-width: 640px) {
  .phase-list,
  .skills-grid,
  .env-grid {
    grid-template-columns: 1fr;
  }
}
</style>
