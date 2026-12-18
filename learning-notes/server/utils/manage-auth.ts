import type { H3Event } from 'h3'

/**
 * 管理模块鉴权：请求头须携带与 runtimeConfig.manageKey（.env 的 MANAGE_KEY）一致的密钥。
 * 未配置密钥时一律拒绝，避免裸奔部署。
 */
export function assertManageKey(event: H3Event) {
  const config = useRuntimeConfig(event)
  const provided = getHeader(event, 'x-manage-key')
  const expected = config.manageKey

  if (!expected || !provided || provided !== expected) {
    throw createError({
      statusCode: 401,
      statusMessage: 'Unauthorized',
      message: '管理模块未解锁：请先在管理页面输入访问密钥',
    })
  }
}
