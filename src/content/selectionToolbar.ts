import type { AppLang } from '../shared/i18n'
import { getT } from '../shared/locales'

const STYLES = `
  :host { all: initial; }
  #bar {
    position: fixed;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 5px;
    border-radius: 12px;
    background: rgba(15, 23, 42, 0.96);
    border: 1px solid rgba(148, 163, 184, 0.35);
    box-shadow: 0 10px 28px rgba(0,0,0,0.35);
    color: #e2e8f0;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    font-size: 12px;
    pointer-events: auto;
    z-index: 2147483647;
    backdrop-filter: blur(10px);
  }
  button {
    appearance: none;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    border: 0;
    border-radius: 8px;
    padding: 6px 9px;
    background: transparent;
    color: #e2e8f0;
    font: inherit;
    font-weight: 750;
    cursor: pointer;
    white-space: nowrap;
  }
  button:hover {
    background: rgba(255,255,255,0.12);
  }
  button.primary {
    color: #67e8f9;
  }
  button.highlight {
    color: #fde047;
  }
  .divider {
    width: 1px;
    height: 18px;
    background: rgba(148, 163, 184, 0.28);
  }
`

export class SelectionToolbar {
  private host: HTMLElement | null = null
  private shadow: ShadowRoot | null = null
  private el: HTMLElement | null = null
  private onCheck: () => void
  private onHighlight: () => void
  private getLang: () => AppLang

  constructor(onCheck: () => void, onHighlight: () => void, getLang: () => AppLang) {
    this.onCheck = onCheck
    this.onHighlight = onHighlight
    this.getLang = getLang
  }

  show(x: number, y: number): void {
    this.hide()

    this.host = document.createElement('div')
    this.host.id = 'quizzz-selection-toolbar-host'
    Object.assign(this.host.style, {
      position: 'fixed',
      top: '0',
      left: '0',
      width: '0',
      height: '0',
      zIndex: '2147483647',
      pointerEvents: 'none',
    })

    this.shadow = this.host.attachShadow({ mode: 'open' })
    const style = document.createElement('style')
    style.textContent = STYLES

    this.el = document.createElement('div')
    this.el.id = 'bar'

    const checkBtn = document.createElement('button')
    checkBtn.className = 'primary'
    checkBtn.type = 'button'
    checkBtn.textContent = getT(this.getLang()).tooltip.selectionCheck
    checkBtn.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      this.onCheck()
    })

    const divider = document.createElement('span')
    divider.className = 'divider'

    const highlightBtn = document.createElement('button')
    highlightBtn.className = 'highlight'
    highlightBtn.type = 'button'
    highlightBtn.textContent = getT(this.getLang()).tooltip.selectionHighlight
    highlightBtn.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      this.onHighlight()
    })

    this.el.append(checkBtn, divider, highlightBtn)
    this.shadow.append(style, this.el)
    document.documentElement.appendChild(this.host)

    requestAnimationFrame(() => this.positionAt(x, y))
  }

  hide(): void {
    this.host?.remove()
    this.host = null
    this.shadow = null
    this.el = null
  }

  get isVisible(): boolean {
    return this.el !== null
  }

  contains(target: EventTarget | null): boolean {
    return !!target && (target === this.host || this.host?.contains(target as Node) === true)
  }

  private positionAt(anchorX: number, anchorY: number): void {
    if (!this.el) return
    const rect = this.el.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const gap = 8

    let x = anchorX - rect.width / 2
    let y = anchorY - rect.height - gap
    if (y < gap) y = anchorY + gap

    x = Math.max(gap, Math.min(x, vw - rect.width - gap))
    y = Math.max(gap, Math.min(y, vh - rect.height - gap))

    Object.assign(this.el.style, { left: `${x}px`, top: `${y}px` })
  }
}
