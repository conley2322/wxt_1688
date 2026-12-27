// 管理员权限中间件（需先经过 authMiddleware）
export function adminMiddleware(req, res, next) {
  if (!req.user) return res.status(401).json({ code: 401, message: '未登录' })
  if (!req.user.is_admin) return res.status(403).json({ code: 403, message: '需要管理员权限' })
  next()
}
