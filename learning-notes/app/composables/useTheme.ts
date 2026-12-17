export function useTheme() {
  const theme = useCookie<'light' | 'dark'>('theme', {
    default: () => 'light',
    watch: true,
  })

  const isDark = computed(() => theme.value === 'dark')

  // 专注模式：默认开启 —— 关闭粒子动效背景，正文文字退化为差异化深色
  const focusMode = useCookie<boolean>('focusMode', {
    default: () => true,
    watch: true,
  })

  function applyTheme(value: 'light' | 'dark') {
    if (import.meta.client) {
      const html = document.documentElement
      if (value === 'dark') {
        html.classList.add('dark')
      } else {
        html.classList.remove('dark')
      }
    }
  }

  function applyFocusMode(value: boolean) {
    if (import.meta.client) {
      document.documentElement.classList.toggle('focus-mode', value)
    }
  }

  function toggleTheme() {
    theme.value = isDark.value ? 'light' : 'dark'
    applyTheme(theme.value)
  }

  function toggleFocusMode() {
    focusMode.value = !focusMode.value
    applyFocusMode(focusMode.value)
  }

  function initTheme() {
    if (import.meta.client) {
      const stored = theme.value
      if (stored) {
        applyTheme(stored)
      } else {
        const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches
        theme.value = prefersDark ? 'dark' : 'light'
        applyTheme(theme.value)
      }
      // 专注模式跟随 cookie（默认 true），挂到 <html> 上供 CSS 消费
      applyFocusMode(focusMode.value)
    }
  }

  return {
    theme: readonly(theme),
    isDark,
    toggleTheme,
    initTheme,
    focusMode: readonly(focusMode),
    toggleFocusMode,
  }
}
