import type { LookupResultData } from '../shared/dictionary'
import { getPosLabel } from '../shared/i18n'
import type { AppLang } from '../shared/i18n'
import { getT } from '../shared/locales'

export interface LookupResult {
  reading?: string;
  definition?: string;
  tags?: { jlpt?: string; partOfSpeech?: string };
  isInLibrary?: boolean;
  source?: LookupResultData['source'];
  hasLocalEntry?: boolean;
  canAutoSave?: boolean;
  needsConfirmation?: boolean;
}

const STYLES = `
  :host { all: initial; }
  #tt {
    position: fixed;
    background: #1a1a2e;
    color: #e0e0e0;
    border: 1px solid #0f3460;
    border-radius: 8px;
    padding: 12px 14px;
    min-width: 200px;
    max-width: 320px;
    font-family: 'Noto Sans JP', system-ui, sans-serif;
    font-size: 13px;
    line-height: 1.5;
    box-shadow: 0 4px 20px rgba(0,0,0,0.5);
    pointer-events: auto;
    z-index: 2147483647;
  }
  .head {
    display: flex;
    align-items: baseline;
    flex-wrap: wrap;
    gap: 6px;
    margin-bottom: 6px;
  }
  .word {
    font-size: 18px;
    font-weight: 700;
    color: #fff;
    letter-spacing: 0.05em;
  }
  .reading {
    font-size: 12px;
    color: #888;
  }
  .badge {
    font-size: 10px;
    padding: 1px 5px;
    border-radius: 3px;
    font-weight: 600;
  }
  .jlpt-N5 { background: #1b5e20; color: #c8e6c9; }
  .jlpt-N4 { background: #0d47a1; color: #bbdefb; }
  .jlpt-N3 { background: #f57f17; color: #fff9c4; }
  .jlpt-N2 { background: #e65100; color: #ffe0b2; }
  .jlpt-N1 { background: #b71c1c; color: #ffcdd2; }
  .jlpt-Khac { background: #37474f; color: #eceff1; }
  .pos { background: #1e3a5f; color: #90caf9; }
  .divider {
    height: 1px;
    background: #0f3460;
    margin: 8px 0;
  }
  .def {
    color: #e0e0e0;
    margin-bottom: 10px;
    font-size: 13px;
  }
  .loading {
    color: #666;
    font-style: italic;
    font-size: 12px;
    margin-bottom: 10px;
  }
  .footer {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
  }
  .footer-actions {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-left: auto;
  }
  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    background: transparent;
    color: #90caf9;
    border: 1px solid #1e3a5f;
    border-radius: 6px;
    cursor: pointer;
    font-family: inherit;
  }
  .icon-btn:hover { border-color: #4fc3f7; color: #4fc3f7; }
  .icon-btn.active {
    background: rgba(79, 195, 247, 0.14);
    border-color: #4fc3f7;
    color: #4fc3f7;
  }
  .add-btn {
    background: #4fc3f7;
    color: #000;
    border: none;
    border-radius: 4px;
    padding: 4px 10px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    font-family: inherit;
  }
  .add-btn:hover { background: #81d4fa; }
  .add-btn:disabled { background: #37474f; color: #888; cursor: default; }
  .added-label {
    font-size: 12px;
    color: #4caf50;
  }
  .hint-label {
    font-size: 11px;
    color: #fbbf24;
  }
  .muted-label {
    font-size: 11px;
    color: #90a4ae;
  }
`

export class Tooltip {
  private host: HTMLElement | null = null
  private shadow: ShadowRoot | null = null
  private el: HTMLElement | null = null
  private word = ''
  private pendingPos: { x: number; y: number } | null = null
  private onAdd: (data: LookupResult & { word: string }) => void
  private getLang: () => AppLang
  constructor(
    onAdd: (data: LookupResult & { word: string }) => void,
    getLang: () => AppLang,
  ) {
    this.onAdd = onAdd
    this.getLang = getLang
  }

  show(word: string, x: number, y: number): void {
    this.word = word
    this.hide()

    this.host = document.createElement('div')
    this.host.id = 'quizzz-tooltip-host'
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
    this.el.id = 'tt'

    this.shadow.appendChild(style)
    this.shadow.appendChild(this.el)
    document.documentElement.appendChild(this.host)

    this.renderLoading()
    this.pendingPos = { x, y }
    // Position after paint so we have dimensions
    requestAnimationFrame(() => this.positionAt(x, y))
  }

  update(data: LookupResult & { word: string }): void {
    if (!this.el) return
    this.renderData(data)
    if (this.pendingPos) {
      requestAnimationFrame(() => this.positionAt(this.pendingPos!.x, this.pendingPos!.y))
    }
  }

  setAdded(): void {
    this.setFooterMessage(getT(this.getLang()).tooltip.added, 'added-label')
  }

  setSaving(): void {
    this.setFooterMessage(getT(this.getLang()).tooltip.saving, 'muted-label')
  }

  setOpeningCapture(): void {
    this.setFooterMessage(getT(this.getLang()).tooltip.openingCapture, 'hint-label')
  }

  setError(message = getT(this.getLang()).tooltip.error): void {
    this.setFooterMessage(message, 'hint-label')
  }

  hide(): void {
    this.host?.remove()
    this.host = null
    this.shadow = null
    this.el = null
    this.pendingPos = null
  }

  get isVisible(): boolean {
    return this.el !== null
  }

  // ---------- private ----------

  private renderLoading(): void {
    if (!this.el) return

    const head = document.createElement('div')
    head.className = 'head'
    const wordSpan = document.createElement('span')
    wordSpan.className = 'word'
    wordSpan.textContent = this.word
    head.appendChild(wordSpan)

    const loading = document.createElement('div')
    loading.className = 'loading'
    loading.textContent = getT(this.getLang()).tooltip.lookingUp

    this.el.replaceChildren(head, loading)
  }

  private renderData(data: LookupResult & { word: string }): void {
    if (!this.el) return

    // Head: word + optional reading + optional badges
    const head = document.createElement('div')
    head.className = 'head'

    const wordSpan = document.createElement('span')
    wordSpan.className = 'word'
    wordSpan.textContent = data.word
    head.appendChild(wordSpan)

    if (data.reading) {
      const reading = document.createElement('span')
      reading.className = 'reading'
      reading.textContent = data.reading
      head.appendChild(reading)
    }

    const jlpt = data.tags?.jlpt ?? ''
    if (jlpt) {
      const badge = document.createElement('span')
      badge.className = `badge ${jlptCssClass(jlpt)}`
      badge.textContent = jlpt
      head.appendChild(badge)
    }

    const pos = data.tags?.partOfSpeech ?? ''
    if (pos) {
      const badge = document.createElement('span')
      badge.className = 'badge pos'
      badge.textContent = getPosLabel(pos, this.getLang())
      head.appendChild(badge)
    }

    // Divider
    const divider = document.createElement('div')
    divider.className = 'divider'

    // Definition
    const defEl = document.createElement('div')
    if (data.definition) {
      defEl.className = 'def'
      defEl.textContent = data.definition
    } else {
      defEl.className = 'loading'
      defEl.textContent = getT(this.getLang()).tooltip.noDefinition
    }

    // Footer
    const footer = document.createElement('div')
    footer.className = 'footer'
    const actions = document.createElement('div')
    actions.className = 'footer-actions'

    if (!data.isInLibrary && data.definition && data.needsConfirmation) {
      const hint = document.createElement('span')
      hint.className = 'muted-label'
      hint.textContent = getT(this.getLang()).tooltip.missingMetadata
      footer.appendChild(hint)
    }

    if (data.isInLibrary) {
      const label = document.createElement('span')
      label.className = 'added-label'
      label.textContent = getT(this.getLang()).tooltip.alreadyInLibrary
      actions.appendChild(label)
    } else {
      const btn = document.createElement('button')
      btn.className = 'add-btn'
      btn.textContent = getT(this.getLang()).tooltip.addBtn
      btn.addEventListener('click', () => this.onAdd(data))
      actions.appendChild(btn)
    }

    footer.appendChild(actions)
    this.el.replaceChildren(head, divider, defEl, footer)
  }

  private positionAt(anchorX: number, anchorY: number): void {
    if (!this.el) return
    const rect = this.el.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight
    const gap = 8

    let x = anchorX - rect.width / 2
    let y = anchorY + gap

    // Flip up if not enough space below
    if (y + rect.height > vh - gap) y = anchorY - rect.height - gap

    // Clamp horizontally
    x = Math.max(gap, Math.min(x, vw - rect.width - gap))
    // Clamp vertically
    y = Math.max(gap, Math.min(y, vh - rect.height - gap))

    Object.assign(this.el.style, { left: `${x}px`, top: `${y}px` })
  }

  private setFooterMessage(message: string, className: string): void {
    if (!this.el) return
    const footer = this.el.querySelector('.footer')
    if (!footer) return
    footer.replaceChildren()
    const label = document.createElement('span')
    label.className = className
    label.textContent = message
    footer.appendChild(label)
  }
}


function jlptCssClass(jlpt: string): string {
  if (['N1', 'N2', 'N3', 'N4', 'N5'].includes(jlpt)) return `jlpt-${jlpt}`
  return 'jlpt-Khac'
}
