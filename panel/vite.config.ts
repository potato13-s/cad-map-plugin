// vite.config.ts — R6：把同步模块的 import './config' alias 到运行时覆盖层 tianditu-token.ts。
// 同步镜像不可手改（npm run sync 单向覆盖）→ 用 alias 在构建期重定向，实现天地图 token 用户自填。
// 其余配置保持 Vite 默认（build/test 行为不变）。
import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  resolve: {
    alias: [
      { find: './config', replacement: fileURLToPath(new URL('./src/tianditu-token.ts', import.meta.url)) },
    ],
  },
})