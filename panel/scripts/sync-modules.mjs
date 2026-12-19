// 从旧项目 cad-map-route-tool 同步面板复用模块（只读源，永不修改它）。
// 用法：node scripts/sync-modules.mjs（仅维护者本机有用：公开仓没有源项目，执行会提示源不存在）。同步副本入库，.sync-meta.json 记录源 commit + 日期（防漂移）。
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const panelRoot = resolve(scriptDir, '..')
const oldRoot = resolve(panelRoot, '../../cad-map-route-tool')

if (!existsSync(oldRoot)) {
  console.error(`源项目不存在：${oldRoot}`)
  process.exit(1)
}

// 同步的源模块（相对旧项目 src/）——导入闭合：这 9 个只互相依赖，无清单外本地导入。
const modules = [
  'geo', 'search', 'composite', 'mapview', 'mapview-amap',
  'mapview-tianditu', 'config', 'frame', 'routes',
]
// 同步的测试（相对旧项目 tests/）——纯函数测试，Node 环境可跑。
const tests = ['geo.test', 'search.test', 'composite.test']

const syncedDir = join(panelRoot, 'src', 'synced')
const testsSyncedDir = join(panelRoot, 'tests', 'synced')
mkdirSync(syncedDir, { recursive: true })
mkdirSync(testsSyncedDir, { recursive: true })

let copied = 0
for (const m of modules) {
  const src = join(oldRoot, 'src', `${m}.ts`)
  const dst = join(syncedDir, `${m}.ts`)
  writeFileSync(dst, readFileSync(src, 'utf8'), 'utf8')
  copied++
}

// 测试：把 '../src/X' 重写为 '../../src/synced/X'（tests/synced/ → src/synced/）。
for (const t of tests) {
  const src = join(oldRoot, 'tests', `${t}.ts`)
  const dst = join(testsSyncedDir, `${t}.ts`)
  let code = readFileSync(src, 'utf8')
  code = code.split("'../src/").join("'../../src/synced/")
  writeFileSync(dst, code, 'utf8')
  copied++
}

// 源仓库 commit（防漂移追溯）。
let sourceCommit = 'unknown'
try {
  sourceCommit = execFileSync('git', ['-C', oldRoot, 'rev-parse', '--short', 'HEAD'], {
    encoding: 'utf8',
  }).trim()
} catch {
  // 旧项目非 git 仓库或 git 不可用 → 记 unknown，不阻断同步。
}

const meta = {
  sourceRepo: oldRoot,
  sourceCommit,
  syncedAt: new Date().toISOString(),
  modules: modules.map((m) => `${m}.ts`),
  tests: tests.map((t) => `${t}.ts`),
}
writeFileSync(join(syncedDir, '.sync-meta.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8')

console.log(`同步完成：${copied} 个文件 → src/synced/ 与 tests/synced/（源 commit ${sourceCommit}）`)
