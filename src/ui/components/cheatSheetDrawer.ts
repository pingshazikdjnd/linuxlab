import {
  CHEAT_SHEET_ITEMS,
  type CheatSheetItem,
  type CompatibilityStatus,
} from '../../config/cheatSheet'
import { decodeDataAttr, encodeDataAttr, escapeHtml } from '../../utils/html'
import { iconSvg } from '../icons'
import { copyToClipboard } from './toast'

const CATEGORIES = [
  '全部',
  '文件目录',
  '文本处理',
  '权限用户',
  '系统进程',
  '网络归档',
  'Shell 与工具',
  '退出码与排错',
] as const

const STATUS_META: Record<CompatibilityStatus, { label: string; cls: string }> = {
  supported: { label: '直接可用', cls: 'compat-ok' },
  adapted: { label: 'BusyBox 适配', cls: 'compat-warn' },
  missing: { label: '镜像未内置', cls: 'compat-muted' },
}

export class CheatSheetDrawer {
  private backdrop: HTMLDivElement
  private searchInput: HTMLInputElement
  private listEl: HTMLDivElement
  private tabsEl: HTMLDivElement
  private countEl: HTMLSpanElement
  private activeCategory = '全部'
  private activeStatus: 'all' | CompatibilityStatus = 'all'
  private isOpen = false

  constructor() {
    this.backdrop = document.createElement('div')
    this.backdrop.className = 'drawer-backdrop hidden'
    this.backdrop.innerHTML = `
      <aside class="drawer-panel" role="dialog" aria-modal="true" aria-label="Linux 命令速查与兼容手册">
        <div class="drawer-header">
          <div class="drawer-header-title">
            <span class="drawer-title-icon">${iconSvg('command', 17)}</span>
            <div>
              <h2>Linux 命令速查 &amp; BusyBox 兼容手册</h2>
              <p class="drawer-subtitle">Buildroot 2013 + BusyBox 1.21 + ash · 报错即搜本机写法与生产对照</p>
            </div>
          </div>
          <button type="button" class="icon-btn" data-action="close-drawer" title="关闭 (Esc)" aria-label="关闭速查抽屉">${iconSvg('close', 16)}</button>
        </div>
        <div class="drawer-controls">
          <div class="search-wrap">
            <span class="search-icon">${iconSvg('search', 16)}</span>
            <input type="search" class="search-input" id="cheatsheet-search" aria-label="搜索 Linux 命令与 BusyBox 差异写法" placeholder="搜索命令、退出码或报错（如 tar / find / 137 / sed）…" />
          </div>
          <div class="drawer-status-row">
            <div class="drawer-status-filters">
              <button type="button" class="pill-btn active" data-status="all">全部 (${CHEAT_SHEET_ITEMS.length})</button>
              <button type="button" class="pill-btn" data-status="supported">直接可用</button>
              <button type="button" class="pill-btn" data-status="adapted">BusyBox 适配</button>
              <button type="button" class="pill-btn" data-status="missing">未内置</button>
            </div>
            <span class="drawer-match-count" id="cheatsheet-count"></span>
          </div>
          <div class="drawer-tabs" id="cheatsheet-tabs"></div>
        </div>
        <div class="drawer-body" id="cheatsheet-list"></div>
      </aside>
    `

    document.body.appendChild(this.backdrop)

    this.searchInput = this.backdrop.querySelector('#cheatsheet-search') as HTMLInputElement
    this.listEl = this.backdrop.querySelector('#cheatsheet-list') as HTMLDivElement
    this.tabsEl = this.backdrop.querySelector('#cheatsheet-tabs') as HTMLDivElement
    this.countEl = this.backdrop.querySelector('#cheatsheet-count') as HTMLSpanElement

    this.renderCategoryTabs()
    this.bindEvents()
    this.renderList()
  }

  private renderCategoryTabs(): void {
    this.tabsEl.innerHTML = CATEGORIES.map(
      (cat) =>
        `<button type="button" class="tab-chip ${cat === this.activeCategory ? 'active' : ''}" data-category="${escapeHtml(cat)}">${escapeHtml(cat)}</button>`,
    ).join('')
  }

  private bindEvents(): void {
    this.backdrop.addEventListener('click', (e) => {
      const target = e.target as HTMLElement
      if (target === this.backdrop || target.closest('[data-action="close-drawer"]')) {
        this.close()
        return
      }
      const tab = target.closest<HTMLElement>('[data-category]')
      if (tab) {
        this.activeCategory = tab.dataset.category || '全部'
        this.renderCategoryTabs()
        this.renderList()
        return
      }
      const statusBtn = target.closest<HTMLElement>('[data-status]')
      if (statusBtn) {
        this.activeStatus = (statusBtn.dataset.status as 'all' | CompatibilityStatus) || 'all'
        this.backdrop.querySelectorAll<HTMLElement>('[data-status]').forEach((btn) => {
          btn.classList.toggle('active', btn === statusBtn)
        })
        this.renderList()
        return
      }
      const copyBtn = target.closest<HTMLElement>('[data-copy]')
      if (copyBtn) {
        const text = decodeDataAttr(copyBtn.dataset.copy)
        if (text) void copyToClipboard(text, copyBtn)
      }
    })

    this.searchInput.addEventListener('input', () => this.renderList())

    window.addEventListener(
      'keydown',
      (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
          e.preventDefault()
          e.stopPropagation()
          this.toggle()
        } else if (e.key === 'Escape' && this.isOpen) {
          e.preventDefault()
          this.close()
        }
      },
      { capture: true },
    )
  }

  private filterItems(): readonly CheatSheetItem[] {
    const q = this.searchInput.value.trim().toLowerCase()
    return CHEAT_SHEET_ITEMS.filter((item) => {
      if (this.activeCategory !== '全部' && item.category !== this.activeCategory) return false
      if (this.activeStatus !== 'all' && item.status !== this.activeStatus) return false
      if (!q) return true
      const haystack = `${item.command} ${item.category} ${item.summary} ${item.gnuExample} ${item.busyboxExample ?? ''} ${item.note ?? ''}`.toLowerCase()
      return haystack.includes(q)
    })
  }

  private renderList(): void {
    const items = this.filterItems()
    this.countEl.textContent = `匹配 ${items.length} 条`
    if (items.length === 0) {
      this.listEl.innerHTML = `<div class="empty-state">没有匹配的命令条目——试试搜索命令名（如 tar、awk）或切回「全部」分类。</div>`
      return
    }

    this.listEl.innerHTML = items
      .map((item) => {
        const st = STATUS_META[item.status]
        const copyTarget = item.busyboxExample || item.gnuExample
        return `
          <article class="cheat-card">
            <div class="cheat-card-top">
              <div class="cheat-cmd-title">
                <code>${escapeHtml(item.command)}</code>
                <span class="cheat-cat">${escapeHtml(item.category)}</span>
              </div>
              <span class="compat-badge ${st.cls}">${st.label}</span>
            </div>
            <p class="cheat-summary">${escapeHtml(item.summary)}</p>
            <div class="cheat-examples">
              <div class="cheat-row">
                <span class="cheat-row-label">GNU 标准</span>
                <code class="cheat-code">${escapeHtml(item.gnuExample)}</code>
                <button type="button" class="mini-copy-btn" data-copy="${encodeDataAttr(item.gnuExample)}">复制</button>
              </div>
              ${
                item.busyboxExample
                  ? `<div class="cheat-row cheat-row-adapted">
                      <span class="cheat-row-label">本机写法</span>
                      <code class="cheat-code">${escapeHtml(item.busyboxExample)}</code>
                      <button type="button" class="mini-copy-btn" data-copy="${encodeDataAttr(copyTarget)}">复制</button>
                    </div>`
                  : ''
              }
            </div>
            ${item.note ? `<p class="cheat-note">${escapeHtml(item.note)}</p>` : ''}
          </article>
        `
      })
      .join('')
  }

  open(prefillQuery?: string): void {
    this.isOpen = true
    this.backdrop.classList.remove('hidden')
    if (prefillQuery !== undefined) {
      this.searchInput.value = prefillQuery
      this.renderList()
    }
    window.requestAnimationFrame(() => {
      this.searchInput.focus()
      this.searchInput.select()
    })
  }

  close(): void {
    this.isOpen = false
    this.backdrop.classList.add('hidden')
  }

  toggle(): void {
    if (this.isOpen) this.close()
    else this.open()
  }
}
