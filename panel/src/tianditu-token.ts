// tianditu-token.ts — 天地图 token 运行时覆盖层（R6 开源易用性）。
// 背景：同步镜像 panel/src/synced/config.ts 不可手改（npm run sync 会覆盖），而开源版要求
// 非代码用户能在面板里自填 token。对策：vite.config.ts 把同步模块的 import './config' alias 到本文件——
// 同步代码拿到的 TIANDITU_TOKEN 是本文件的 live binding；main.ts 启动注入用户录入值（localStorage），
// 留空回退内置（本机=真实 token、开源版=空占位）。不碰同步源码、不碰旧项目。
import { TIANDITU_TOKEN as BUILTIN } from './synced/config'

/** 透传同步 config 的其余导出（alias 重定向后同步模块仍要这些名字；唯 TIANDITU_TOKEN 走 live 覆盖）。 */
export { AMAP_STYLE, AMAP_KEY, AMAP_SECURITY_JSCODE } from './synced/config'

let _token = BUILTIN

/** live binding：同步模块 import { TIANDITU_TOKEN } 实际取到此变量当前值。 */
export { _token as TIANDITU_TOKEN }

/** 注入用户 token；空/空白回退内置。 */
export function setTiandituToken(v: string): void {
  _token = v && v.trim() ? v.trim() : BUILTIN
}

/** 当前生效 token（诊断/测试用）。 */
export function getTiandituToken(): string {
  return _token
}