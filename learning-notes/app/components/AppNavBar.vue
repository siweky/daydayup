<script setup lang="ts">
const { isDark, toggleTheme, focusMode, toggleFocusMode } = useTheme()

const mobileMenuOpen = ref(false)
const searchQuery = ref('')

const navLinks = [
  { label: '首页', to: '/' },
  { label: '笔记', to: '/notes' },
  { label: 'Nuxt', to: '/nuxt' },
  { label: 'Nitro', to: '/nitro' },
  { label: 'Python', to: '/python' },
  { label: 'AI Agent', to: '/ai-agent' },
  { label: '后端与运维', to: '/backend-ops' },
  { label: '书签', to: '/bookmarks' },
  { label: '小工具', to: '/tools' },
]

// 「管理」入口仅在当前浏览器会话解锁过管理模块后才显示
const manageUnlocked = ref(false)

function refreshManageVisibility() {
  try {
    manageUnlocked.value = Boolean(sessionStorage.getItem('manage-key'))
  } catch {
    manageUnlocked.value = false
  }
}

onMounted(() => {
  refreshManageVisibility()
})

watch(() => route.fullPath, () => {
  refreshManageVisibility()
})

function closeMobile() {
  mobileMenuOpen.value = false
}

const route = useRoute()

watch(() => route.path, () => {
  closeMobile()
})
</script>

<template>
  <nav class="navbar">
    <div class="navbar-inner">
      <NuxtLink to="/" class="navbar-brand" aria-label="返回首页">
        <svg class="logo-svg" viewBox="0 0 48 48" width="28" height="28" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <defs>
            <linearGradient id="logo-trail" x1="0" y1="1" x2="1" y2="0">
              <stop offset="0%" stop-color="#6366f1"/>
              <stop offset="100%" stop-color="#a855f7"/>
            </linearGradient>
            <linearGradient id="logo-star" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#f59e0b"/>
              <stop offset="100%" stop-color="#f97316"/>
            </linearGradient>
          </defs>
          <!-- 上升轨迹：daydayup -->
          <path d="M8 40 C 17 40, 19.5 27, 28 27 C 36.5 27, 39 14, 47 14" fill="none" stroke="url(#logo-trail)" stroke-width="3" stroke-linecap="round"/>
          <!-- 三个成长节点 -->
          <circle cx="8" cy="40" r="3.6" fill="#6366f1"/>
          <circle cx="28" cy="27" r="3.6" fill="#818cf8"/>
          <circle cx="47" cy="14" r="3.6" fill="#a855f7"/>
          <!-- 终点星：目标与里程碑 -->
          <path d="M43 2.5 l1.9 4 4 1.9 -4 1.9 -1.9 4 -1.9 -4 -4 -1.9 4 -1.9 z" fill="url(#logo-star)"/>
        </svg>
      </NuxtLink>

      <ul class="navbar-links">
        <li v-for="link in navLinks" :key="link.to">
          <NuxtLink :to="link.to">{{ link.label }}</NuxtLink>
        </li>
        <li v-if="manageUnlocked" class="nav-manage-link">
          <NuxtLink to="/manage">管理</NuxtLink>
        </li>
      </ul>

      <div class="navbar-actions">
        <div class="nav-search">
          <svg class="search-icon-svg" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="11" cy="11" r="8"/>
            <line x1="21" y1="21" x2="16.65" y2="16.65"/>
          </svg>
          <input
            v-model="searchQuery"
            type="text"
            class="search-input"
            placeholder="搜索文章..."
          />
        </div>
        <button class="theme-toggle" :title="isDark ? '切换亮色模式' : '切换暗色模式'" @click="toggleTheme">
          <svg v-if="isDark" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>
          </svg>
          <svg v-else viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>
          </svg>
        </button>
        <button
          class="theme-toggle focus-toggle"
          :class="{ 'focus-on': focusMode }"
          :title="focusMode ? '专注模式已开启：点击恢复粒子背景与渐变文字' : '专注模式已关闭：点击关闭粒子背景并简化文字'"
          :aria-pressed="focusMode"
          @click="toggleFocusMode"
        >
          <svg v-if="focusMode" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="10"/>
            <line x1="8" y1="12" x2="16" y2="12"/>
          </svg>
          <svg v-else viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <circle cx="12" cy="12" r="3"/>
            <path d="M12 1v4M12 19v4M4.22 4.22l2.83 2.83M16.95 16.95l2.83 2.83M1 12h4M19 12h4M4.22 19.78l2.83-2.83M16.95 7.05l2.83-2.83"/>
          </svg>
        </button>
        <button class="hamburger" @click="mobileMenuOpen = !mobileMenuOpen">
          <span></span>
          <span></span>
          <span></span>
        </button>
      </div>
    </div>
  </nav>

  <div class="mobile-nav" :class="{ open: mobileMenuOpen }">
    <NuxtLink v-for="link in navLinks" :key="link.to" :to="link.to" @click="closeMobile">
      {{ link.label }}
    </NuxtLink>
    <NuxtLink v-if="manageUnlocked" to="/manage" @click="closeMobile">
      管理
    </NuxtLink>
  </div>
</template>
