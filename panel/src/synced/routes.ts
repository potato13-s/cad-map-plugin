// 线路状态机：多条线路、活动线路、撤销、完成、长度计算
import { haversine, type LatLng } from './geo'

export interface Route {
  id: string
  name: string
  points: LatLng[]
}

function generateId(): string {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

export class RouteState {
  routes: Route[] = []
  active: Route | null = null
  /** 隐藏线路 id 集合（仅会话，不落盘） */
  hidden: Set<string> = new Set()

  private newRoute(): Route {
    const route: Route = {
      id: generateId(),
      name: `线路${this.routes.length + 1}`,
      points: [],
    }
    this.routes.push(route)
    return route
  }

  /** 开始一条新线路并成为活动线路 */
  startDrawing(): void {
    this.active = this.newRoute()
  }

  /** 向活动线路追加一个点；**无活动线路时不加点**（绘制模式由 UI 门控：点按钮/Ctrl+B 才进入，#2） */
  addPoint(p: LatLng): void {
    if (!this.active) return
    this.active.points.push(p)
  }

  /** 撤销"最后活动的那条线路"（绘制中则是 active）的最后一个点；该线路点空了则删除该线路 */
  undo(): void {
    const route = this.active ?? this.routes[this.routes.length - 1]
    if (!route) return
    route.points.pop()
    if (route.points.length === 0) {
      this.routes = this.routes.filter((r) => r.id !== route.id)
      if (this.active === route) this.active = this.routes[this.routes.length - 1] ?? null
    }
  }

  /** 结束当前活动线路（线路保留，可继续开新线路） */
  finishRoute(): void {
    this.active = null
  }

  /** 切换线路显隐（隐藏 = 屏幕不显示 + 不导出） */
  toggleHidden(id: string): void {
    if (this.hidden.has(id)) this.hidden.delete(id)
    else this.hidden.add(id)
  }

  isHidden(id: string): boolean {
    return this.hidden.has(id)
  }

  /** 移除线路及其 hidden 记录；若移除的是 active，active 指向最后一条剩余线路或 null */
  removeRoute(id: string): void {
    this.routes = this.routes.filter((r) => r.id !== id)
    this.hidden.delete(id)
    if (this.active && this.active.id === id) {
      this.active = this.routes[this.routes.length - 1] ?? null
    }
  }

  /** 可见线路（排除 hidden，保持原顺序） */
  visibleRoutes(): Route[] {
    return this.routes.filter((r) => !this.hidden.has(r.id))
  }

  /** 一条线路的总长（米） */
  routeTotal(route: Route): number {
    let total = 0
    for (const seg of this.segmentLengths(route)) total += seg
    return total
  }

  /**
   * 橡皮筋状态（spec §3.10）：segM = 末点→光标（当前段，未落点）；
   * totalM = 本线**已画**总长，不含当前段（标签「本线 Y 米」用）
   */
  rubberState(route: Route, cursor: LatLng): { segM: number; totalM: number } {
    const last = route.points[route.points.length - 1]
    const segM = haversine(last, cursor)
    return { segM, totalM: this.routeTotal(route) }
  }

  /** 清空所有线路（含 hidden 记录） */
  clearAll(): void {
    this.routes = []
    this.active = null
    this.hidden.clear()
  }

  /** 所有线路的总长度（米）= 各段 haversine 之和 */
  totalLength(): number {
    let total = 0
    for (const route of this.routes) {
      for (const seg of this.segmentLengths(route)) total += seg
    }
    return total
  }

  /** 一条线路的逐段长度（米），段数 = points.length - 1 */
  segmentLengths(route: Route): number[] {
    const out: number[] = []
    for (let i = 1; i < route.points.length; i++) {
      out.push(haversine(route.points[i - 1], route.points[i]))
    }
    return out
  }
}
