import { useState, useEffect, useCallback } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import type { AppLang } from '../shared/i18n'
import type { LanguageCode, Settings, Deck } from '../shared/types'
import { DEFAULT_DECK_ID } from '../shared/types'
import { LANGUAGE_NAMES, getLanguageName } from '../shared/i18n'
import { getEngagementState, updateEngagementState } from '../shared/engagement'
import { updateSettings } from '../shared/storage'
import { setDecks, getDecks } from '../shared/storage'
import { getT } from '../shared/locales'

type GuideT = ReturnType<typeof getT>['guide']

type GuideSection = {
  id: string
  eyebrow: string
  title: string
  description: string
  steps: string[]
  tips: string[]
  mockup: ReactNode
}

const cardStyle: CSSProperties = {
  background: 'linear-gradient(160deg, color-mix(in srgb, var(--surface-soft) 90%, #38bdf8 7%), color-mix(in srgb, var(--surface) 94%, #1e3a8a 6%))',
  border: '1px solid color-mix(in srgb, #60a5fa 18%, var(--border))',
  borderRadius: 22,
  boxShadow: '0 16px 32px rgba(2, 6, 23, 0.16), inset 0 1px 0 rgba(255,255,255,0.05)',
}

const pillStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 6,
  padding: '5px 10px',
  borderRadius: 999,
  border: '1px solid color-mix(in srgb, var(--accent) 30%, var(--border))',
  background: 'color-mix(in srgb, var(--accent) 10%, transparent)',
  color: 'var(--accent)',
  fontSize: '0.72rem',
  fontWeight: 800,
}

function MiniButton({ children, tone = 'muted', title }: { children: ReactNode; tone?: 'accent' | 'muted' | 'good' | 'bad'; title?: string }) {
  const color = tone === 'accent' ? 'var(--accent)' : tone === 'good' ? 'var(--correct)' : tone === 'bad' ? 'var(--wrong)' : 'var(--text-muted)'
  return (
    <span title={title} style={{ padding: '5px 8px', borderRadius: 8, border: `1px solid color-mix(in srgb, ${color} 34%, var(--border))`, background: `color-mix(in srgb, ${color} 10%, transparent)`, color, fontSize: '0.72rem', fontWeight: 800, cursor: title ? 'help' : 'default' }}>
      {children}
    </span>
  )
}

function BrowserFrame({ children, title }: { children: ReactNode; title: string }) {
  return (
    <div style={{ background: 'rgba(2,6,23,0.22)', border: '1px solid var(--border)', borderRadius: 18, overflow: 'hidden' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '10px 12px', borderBottom: '1px solid var(--border)', background: 'color-mix(in srgb, var(--surface-soft) 80%, transparent)' }}>
        <span style={{ width: 9, height: 9, borderRadius: '50%', background: '#ef4444' }} />
        <span style={{ width: 9, height: 9, borderRadius: '50%', background: '#f59e0b' }} />
        <span style={{ width: 9, height: 9, borderRadius: '50%', background: '#22c55e' }} />
        <span style={{ marginLeft: 8, color: 'var(--text-muted)', fontSize: '0.72rem', fontWeight: 700 }}>{title}</span>
      </div>
      <div style={{ padding: 14 }}>{children}</div>
    </div>
  )
}

function PopupMockup({ t, lang }: { t: GuideT; lang: AppLang }) {
  const m = t.mockups.popup
  return (
    <BrowserFrame title={m.title}>
      <div style={{ width: 270, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 8, color: '#0f172a' }}>
        <div style={{ background: '#f8fbff', borderRadius: 12, padding: '8px 10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', boxShadow: '0 8px 18px rgba(15,23,42,0.08)' }}>
          <strong style={{ fontSize: '0.92rem', color: '#0f172a' }}>VocabTap <span style={{ color: '#f59e0b', fontSize: '0.66rem' }}>🔥 7d</span></strong>
          <div style={{ display: 'flex', gap: 4 }}>
            {['⏻', '✎', '☼', m.otherLangCode, '⚙'].map((item, index) => (
              <span key={item} title={m.iconTips[index]} style={{ minWidth: 24, height: 24, borderRadius: 8, display: 'grid', placeItems: 'center', border: '1px solid #cbd5e1', background: item === lang ? '#e0f2fe' : '#eef6ff', color: '#0f72a7', fontSize: '0.68rem', fontWeight: 800, cursor: 'help' }}>{item}</span>
            ))}
          </div>
        </div>
        <div style={{ background: '#f8fbff', borderRadius: 12, padding: '10px 8px', display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 5, boxShadow: '0 8px 18px rgba(15,23,42,0.08)' }}>
          {[
            ['3595', m.labels.total, '#0ea5e9'],
            ['860', m.labels.due, '#ef4444'],
            ['2307', m.labels.newWords, '#64748b'],
            ['169', m.labels.today, '#0ea5e9'],
          ].map(([value, label, color]) => (
            <div key={label} style={{ textAlign: 'center' }}>
              <div style={{ color, fontWeight: 950, lineHeight: 1, fontSize: '1rem' }}>{value}</div>
              <div style={{ color: '#64748b', fontSize: '0.57rem', marginTop: 3, whiteSpace: 'nowrap' }}>{label}</div>
            </div>
          ))}
        </div>
        <div style={{ background: '#f8fbff', borderRadius: 12, padding: 9, boxShadow: '0 8px 18px rgba(15,23,42,0.08)' }}>
          <div title={m.quizTooltip} style={{ padding: '9px 10px', borderRadius: 10, background: 'linear-gradient(135deg, #1da7df, #0875a8)', color: '#fff', textAlign: 'center', fontWeight: 950, cursor: 'help' }}>
            ▶ {m.labels.quiz} (860)
          </div>
        </div>
        <div style={{ background: '#f8fbff', borderRadius: 12, padding: 10, display: 'grid', gap: 8, boxShadow: '0 8px 18px rgba(15,23,42,0.08)' }}>
          <div style={{ color: '#64748b', fontSize: '0.58rem', fontWeight: 900, letterSpacing: '0.08em' }}>QUIZ <span style={{ color: '#16a34a' }}>●Auto</span></div>
          <div style={{ display: 'grid', gridTemplateColumns: '62px 1fr', gap: 8, alignItems: 'center' }}>
            <span style={{ color: '#64748b', fontSize: '0.72rem' }}>{m.labels.mode}</span>
            <div style={{ display: 'flex', gap: 4 }}>
              {m.modeChips.map((item, index) => (
                <span key={item} style={{ padding: '5px 7px', borderRadius: 7, background: index === 0 ? '#0ea5e9' : '#eef2f7', color: index === 0 ? '#001827' : '#475569', fontSize: '0.62rem', fontWeight: 900 }}>{item}</span>
              ))}
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            {[[m.labels.count, '10'], [m.labels.mins, '5']].map(([label, value]) => (
              <div key={label} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                <span style={{ color: '#64748b', fontSize: '0.72rem' }}>{label}</span>
                <span style={{ width: 18, height: 18, borderRadius: 6, background: '#eef2f7', display: 'grid', placeItems: 'center', color: '#64748b' }}>-</span>
                <strong style={{ minWidth: 28, padding: '2px 5px', borderRadius: 6, border: '1px solid #cbd5e1', textAlign: 'center' }}>{value}</strong>
                <span style={{ width: 18, height: 18, borderRadius: 6, background: '#eef2f7', display: 'grid', placeItems: 'center', color: '#64748b' }}>+</span>
              </div>
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
            {[[m.labels.auto, true], [m.labels.tab, false]].map(([label, active]) => (
              <div key={String(label)} title={label === m.labels.auto ? m.autoTooltip : m.tabTooltip} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'help' }}>
                <span style={{ color: '#64748b', fontSize: '0.68rem' }}>{label}</span>
                <span style={{ width: 34, height: 18, borderRadius: 999, background: active ? '#0ea5e9' : '#e2e8f0', padding: 2, display: 'flex', justifyContent: active ? 'flex-end' : 'flex-start' }}><span style={{ width: 14, height: 14, borderRadius: '50%', background: '#fff' }} /></span>
              </div>
            ))}
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
            {[m.labels.single, m.labels.bulk].map((item) => (
              <span key={item} title={item === m.labels.bulk ? m.bulkTooltip : m.singleTooltip} style={{ padding: '6px 4px', borderRadius: 8, border: '1px dashed #cbd5e1', color: '#0ea5e9', textAlign: 'center', fontSize: '0.7rem', fontWeight: 900, cursor: 'help' }}>{item}</span>
            ))}
          </div>
        </div>
      </div>
    </BrowserFrame>
  )
}

function BulkImportMockup({ t }: { t: GuideT }) {
  const m = t.mockups.bulkImport
  return (
    <BrowserFrame title={m.title}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <MiniButton tone="accent" title={m.textTooltip}>{m.textLabel}</MiniButton>
          <MiniButton title={m.jsonTooltip}>JSON</MiniButton>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
          {[m.groupChip, m.jlptChip, m.typeChip].map((item) => (
            <div key={item} style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 9, color: 'var(--text-muted)', fontSize: '0.72rem', fontWeight: 800 }}>{item}</div>
          ))}
        </div>
        <div style={{ border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden', background: 'var(--surface)' }}>
          {[
            ['食べる', 'たべる', m.sampleEat],
            ['飲む', 'のむ', m.sampleDrink],
            ['見る', 'みる', m.sampleSee],
          ].map((row, index) => (
            <div key={row[0]} style={{ display: 'grid', gridTemplateColumns: '0.9fr 1fr 1.2fr', gap: 8, padding: '9px 11px', background: index % 2 ? 'var(--surface)' : 'var(--surface-soft)', fontSize: '0.78rem' }}>
              <strong>{row[0]}</strong>
              <span style={{ color: 'var(--text-muted)' }}>{row[1]}</span>
              <span style={{ color: 'var(--accent)', fontWeight: 800 }}>{row[2]}</span>
            </div>
          ))}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
          {[
            ['3', m.validLabel, 'var(--correct)'],
            ['0', m.skippedLabel, 'var(--text-muted)'],
            ['0', m.errorsLabel, 'var(--wrong)'],
          ].map(([value, label, color]) => (
            <div key={label} style={{ borderRadius: 12, border: '1px solid var(--border)', background: 'var(--surface)', padding: 10, textAlign: 'center' }}>
              <div style={{ color, fontWeight: 950, fontSize: '1.1rem' }}>{value}</div>
              <div style={{ color: 'var(--text-muted)', fontSize: '0.68rem' }}>{label}</div>
            </div>
          ))}
        </div>
        <MiniButton tone="good" title={m.importTooltip}>{m.importBtn}</MiniButton>
      </div>
    </BrowserFrame>
  )
}

function CaptureMockup({ t }: { t: GuideT }) {
  const m = t.mockups.capture
  return (
    <BrowserFrame title={m.title}>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 10 }}>
        <div style={{ padding: 12, borderRadius: 14, border: '1px dashed var(--accent)', background: 'color-mix(in srgb, var(--accent) 8%, transparent)' }}>
          <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>{m.selectedText}</div>
          <div style={{ marginTop: 4, fontSize: '1.25rem', fontWeight: 900 }}>勉強する</div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 10 }}>
            <div style={{ color: 'var(--text-muted)', fontSize: '0.68rem' }}>reading</div>
            <strong>べんきょうする</strong>
          </div>
          <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 10 }}>
            <div style={{ color: 'var(--text-muted)', fontSize: '0.68rem' }}>JLPT</div>
            <strong>N5</strong>
          </div>
        </div>
        <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, padding: 10 }}>
          <div style={{ color: 'var(--text-muted)', fontSize: '0.68rem' }}>{m.meaningLabel}</div>
          <strong>{m.sampleStudy}</strong>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <MiniButton tone="accent" title={m.shortcutTooltip}>Ctrl+Shift+Q</MiniButton>
          <MiniButton title={m.rightClickTooltip}>{m.rightClickBtn}</MiniButton>
          <MiniButton tone="good" title={m.autoLookupTooltip}>{m.autoLookupBtn}</MiniButton>
        </div>
      </div>
    </BrowserFrame>
  )
}

function QuickHighlightMockup({ t, lang }: { t: GuideT; lang: AppLang }) {
  const m = t.mockups.highlight
  const extra = getT(lang).guideExtra
  return (
    <BrowserFrame title={m.title}>
      <div style={{ background: '#f8fafc', color: '#1f2937', borderRadius: 14, padding: 18, lineHeight: 1.75, fontSize: '0.88rem', position: 'relative' }}>
        <div>{m.selectAny}</div>
        <div style={{ marginTop: 8 }}>
          {m.toolbarPrefix}
          <span style={{ background: '#67e8f9', color: '#0f172a', fontWeight: 900, padding: '1px 4px', borderRadius: 3 }}>{m.checkChip}</span>
          {m.andText}
          <span style={{ background: '#fef08a', color: '#b91c1c', fontWeight: 900, padding: '1px 4px', borderRadius: 3 }}>{extra.highlightLabel}</span>.
        </div>
        <div style={{ marginTop: 12 }}>
          <mark style={{ background: '#fef08a', color: 'inherit', borderRadius: 3, padding: '0 2px' }}>
            {m.stayUntilReload}
          </mark>
        </div>
        <div style={{ position: 'absolute', top: 54, left: 150, display: 'inline-flex', gap: 4, padding: 5, borderRadius: 12, background: '#0f172a', color: '#e2e8f0', boxShadow: '0 10px 28px rgba(0,0,0,0.25)', fontSize: '0.72rem', fontWeight: 800 }}>
          <span title={m.checkTooltip} style={{ padding: '5px 8px', color: '#67e8f9', cursor: 'help' }}>🔍 {m.checkLabel}</span>
          <span style={{ width: 1, background: 'rgba(148,163,184,0.35)' }} />
          <span title={m.highlightTooltip} style={{ padding: '5px 8px', color: '#fde047', cursor: 'help' }}>🖍️ {extra.highlightLabel}</span>
        </div>
      </div>
    </BrowserFrame>
  )
}

function LibraryMockup({ t }: { t: GuideT }) {
  const m = t.mockups.library
  const rows = [
    ['食べる', 'N5', m.sampleEat, '92%'],
    ['覚える', 'N4', m.sampleRemember, '76%'],
    ['会議', 'N3', m.sampleMeeting, '—'],
  ]
  return (
    <BrowserFrame title={m.title}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <MiniButton title={m.searchTooltip}>🔎 {m.searchBtn}</MiniButton>
          <MiniButton title={m.jlptTooltip}>JLPT</MiniButton>
          <MiniButton title={m.statusTooltip}>{m.statusBtn}</MiniButton>
          <MiniButton title={m.flagTooltip}>Flag</MiniButton>
          <MiniButton title={m.groupTooltip}>{m.groupBtn}</MiniButton>
        </div>
        <div style={{ border: '1px solid var(--border)', borderRadius: 14, overflow: 'hidden' }}>
          {rows.map((row, index) => (
            <div key={row[0]} style={{ display: 'grid', gridTemplateColumns: '1.2fr 0.6fr 1.5fr 0.6fr', gap: 8, padding: 10, background: index % 2 ? 'var(--surface)' : 'var(--surface-soft)', alignItems: 'center', fontSize: '0.78rem' }}>
              <strong>{row[0]}</strong>
              <span style={{ color: 'var(--accent)', fontWeight: 900 }}>{row[1]}</span>
              <span style={{ color: 'var(--text-muted)' }}>{row[2]}</span>
              <span>{row[3]}</span>
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <MiniButton tone="accent" title={m.quizSelectionTooltip}>{m.quizSelectionBtn}</MiniButton>
          <MiniButton tone="bad" title={m.resetTooltip}>{m.resetBtn}</MiniButton>
        </div>
      </div>
    </BrowserFrame>
  )
}

function QuizMockup({ t }: { t: GuideT }) {
  const m = t.mockups.quiz
  return (
    <BrowserFrame title={m.title}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={{ ...cardStyle, padding: 18, textAlign: 'center' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-muted)', fontSize: '0.72rem', marginBottom: 10 }}>
            <span>{m.modeLabel}</span>
            <span>03 / 10</span>
          </div>
          <div style={{ fontSize: '2.2rem', fontWeight: 900 }}>走る</div>
          <div style={{ marginTop: 8, color: 'var(--text-muted)' }}>{m.chooseMeaning}</div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
          {m.choices.map((choice, index) => (
            <div key={choice} style={{ padding: 10, borderRadius: 12, border: `1px solid ${index === 0 ? 'var(--correct)' : 'var(--border)'}`, background: index === 0 ? 'color-mix(in srgb, var(--correct) 12%, var(--surface))' : 'var(--surface)', textAlign: 'center', fontWeight: 800 }}>
              {choice}
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <MiniButton tone="good" title={m.correctTooltip}>{m.correctBtn}</MiniButton>
          <MiniButton tone="bad" title={m.wrongTooltip}>{m.wrongBtn}</MiniButton>
        </div>
      </div>
    </BrowserFrame>
  )
}

function StatsSyncMockup({ t, lang }: { t: GuideT; lang: AppLang }) {
  const m = t.mockups.statsSync
  const extra = getT(lang).guideExtra
  const bars = [20, 42, 12, 64, 34, 80, 56, 92, 48, 72]
  return (
    <BrowserFrame title={m.title}>
      <div style={{ display: 'grid', gap: 12 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
          {[
            ['240', m.wordsLabel],
            ['128', m.studiedLabel],
            ['18', m.activeDaysLabel],
          ].map(([value, label]) => (
            <div key={label} style={{ ...cardStyle, borderRadius: 14, padding: 12, textAlign: 'center' }}>
              <div style={{ color: 'var(--accent)', fontWeight: 900, fontSize: '1.25rem' }}>{value}</div>
              <div style={{ color: 'var(--text-muted)', fontSize: '0.68rem' }}>{label}</div>
            </div>
          ))}
        </div>
        <div style={{ height: 96, display: 'flex', alignItems: 'flex-end', gap: 6, padding: 12, border: '1px solid var(--border)', borderRadius: 14, background: 'var(--surface)' }}>
          {bars.map((height, index) => (
            /* react-doctor-disable-next-line react-doctor/no-array-index-as-key */
            <span key={`bar-${index}-${height}`} style={{ flex: 1, height, borderRadius: 6, background: index === bars.length - 1 ? 'var(--accent)' : '#38bdf8', opacity: index % 3 === 0 ? 0.55 : 1 }} />
          ))}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <MiniButton tone="accent" title={m.googleTooltip}>Google</MiniButton>
          <MiniButton tone="good" title={m.syncTooltip}>{extra.syncNowLabel}</MiniButton>
          <MiniButton title={m.dictTooltip}>{m.dictBtn}</MiniButton>
        </div>
      </div>
    </BrowserFrame>
  )
}

function DecksMockup({ t }: { t: GuideT }) {
  const m = t.mockups.decks
  return (
    <BrowserFrame title={m.title}>
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '10px 12px', borderRadius: 12, background: 'color-mix(in srgb, var(--accent) 10%, var(--surface))', border: '1px solid color-mix(in srgb, var(--accent) 30%, var(--border))' }}>
          <span style={{ fontSize: '1.1rem' }}>🇯🇵</span>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 900, fontSize: '0.85rem' }}>{m.japaneseName}</div>
            <div style={{ color: 'var(--text-muted)', fontSize: '0.68rem' }}>{m.japanesePair}</div>
          </div>
          <MiniButton tone="accent" title={m.activeTooltip}>{m.activeBtn}</MiniButton>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '10px 12px', borderRadius: 12, background: 'var(--surface)', border: '1px solid var(--border)' }}>
          <span style={{ fontSize: '1.1rem' }}>🇨🇳</span>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 900, fontSize: '0.85rem' }}>{m.chineseName}</div>
            <div style={{ color: 'var(--text-muted)', fontSize: '0.68rem' }}>{m.chinesePair}</div>
          </div>
          <MiniButton title={m.switchTooltip}>{m.switchBtn}</MiniButton>
        </div>
        <div style={{ padding: 12, borderRadius: 12, border: '1px dashed var(--accent)', background: 'color-mix(in srgb, var(--accent) 6%, transparent)' }}>
          <div style={{ fontWeight: 900, fontSize: '0.78rem', color: 'var(--accent)', marginBottom: 8 }}>+ {m.newDeck}</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 8px', fontSize: '0.72rem', color: 'var(--text-muted)' }}>{m.nameField}</div>
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 8px', fontSize: '0.72rem', color: 'var(--text-muted)' }}>{m.sourceField}</div>
            <div style={{ background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, padding: '6px 8px', fontSize: '0.72rem', color: 'var(--text-muted)' }}>{m.targetField}</div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <MiniButton tone="accent" title={m.separateProgressTooltip}>{m.separateProgressBtn}</MiniButton>
          <MiniButton tone="good" title={m.syncedTooltip}>{m.syncedBtn}</MiniButton>
        </div>
      </div>
    </BrowserFrame>
  )
}

function SettingsMockup({ t }: { t: GuideT }) {
  const m = t.mockups.settings
  const rows = [m.themeRow, m.intervalRow, m.questionsRow, m.answerRow, m.masteryRow, m.soundRow]
  return (
    <BrowserFrame title={m.title}>
      <div style={{ display: 'grid', gap: 8 }}>
        {rows.map((row) => (
          <div key={row.label} title={row.hint} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'center', padding: 10, borderRadius: 12, background: 'var(--surface)', border: '1px solid var(--border)', cursor: 'help' }}>
            <span style={{ color: 'var(--text-muted)', fontSize: '0.78rem' }}>{row.label}</span>
            <strong style={{ fontSize: '0.78rem' }}>{row.value}</strong>
          </div>
        ))}
      </div>
    </BrowserFrame>
  )
}

function buildContent(t: GuideT, lang: AppLang): { sections: GuideSection[] } {
  const s = t.sections
  return { sections: [
    { id: 'decks', ...s.decks, mockup: <DecksMockup t={t} /> },
    { id: 'bulk-import', ...s.bulkImport, mockup: <BulkImportMockup t={t} /> },
    { id: 'popup', ...s.popup, mockup: <PopupMockup t={t} lang={lang} /> },
    { id: 'quiz', ...s.quiz, mockup: <QuizMockup t={t} /> },
    { id: 'capture', ...s.capture, mockup: <CaptureMockup t={t} /> },
    { id: 'highlight', ...s.highlight, mockup: <QuickHighlightMockup t={t} lang={lang} /> },
    { id: 'library', ...s.library, mockup: <LibraryMockup t={t} /> },
    { id: 'stats', ...s.stats, mockup: <StatsSyncMockup t={t} lang={lang} /> },
    { id: 'settings', ...s.settings, mockup: <SettingsMockup t={t} /> },
    { id: 'sync', ...s.sync, mockup: <StatsSyncMockup t={t} lang={lang} /> },
    { id: 'thanks', ...s.thanks, mockup: <></> },
  ]}
}

// ---- Onboarding flow ----

const NATIVE_LANGS: LanguageCode[] = ['vi', 'en', 'zh', 'ko', 'fr', 'de', 'es', 'it', 'th', 'pt', 'ru', 'ar']
const TARGET_LANGS: LanguageCode[] = ['ja', 'zh', 'en', 'ko', 'fr', 'de', 'es', 'it', 'th', 'pt', 'ru', 'ar']

const langBtnStyle = (selected: boolean): CSSProperties => ({
  padding: '10px 16px',
  borderRadius: 14,
  border: selected ? '2px solid var(--accent)' : '1px solid var(--border)',
  background: selected ? 'color-mix(in srgb, var(--accent) 14%, var(--surface))' : 'var(--surface)',
  color: selected ? 'var(--accent)' : 'var(--text)',
  fontWeight: selected ? 800 : 500,
  fontSize: '0.88rem',
  cursor: 'pointer',
  transition: 'all 0.15s',
  textAlign: 'left' as const,
})

function OnboardingFlow({ lang, onDone }: { lang: AppLang; onDone: () => void }) {
  const [phase, setPhase] = useState<'native' | 'target'>('native')
  const [nativeLang, setNativeLang] = useState<LanguageCode>(lang === 'en' ? 'en' : 'vi')
  const [targetLang, setTargetLang] = useState<LanguageCode>('ja')
  const [saving, setSaving] = useState(false)
  const logoUrl = chrome.runtime.getURL('icons/icon128.png')

  const t = getT(lang).guide.onboarding

  const handleFinish = useCallback(async () => {
    setSaving(true)
    try {
      const uiLang: Settings['language'] = nativeLang === 'en' ? 'en' : nativeLang === 'vi' ? 'vi' : 'auto'
      await updateSettings({ language: uiLang })

      const decks = await getDecks()
      const defaultDeck = decks.find(d => d.id === DEFAULT_DECK_ID)
      if (defaultDeck) {
        defaultDeck.sourceLang = targetLang
        defaultDeck.targetLang = nativeLang
        defaultDeck.name = getLanguageName(targetLang, lang)
        defaultDeck.updatedAt = Date.now()
        await setDecks(decks)
        chrome.runtime.sendMessage({ type: 'DECKS_CHANGED' }).catch(() => {})
      }
      await updateEngagementState({ onboardingDone: true })
      onDone()
    } catch {
      setSaving(false)
    }
  }, [nativeLang, targetLang, lang, onDone])

  const availableTargets = TARGET_LANGS.filter(l => l !== nativeLang)

  return (
    <div style={{ maxWidth: 600, width: '100%', margin: '0 auto', padding: '40px 0' }}>
      <div style={{ ...cardStyle, padding: '32px 36px', textAlign: 'center' }}>
        <img src={logoUrl} alt="VocabTap" style={{ width: 72, height: 72, borderRadius: 20, margin: '0 auto 16px', display: 'block' }} />
        <h1 style={{ margin: '0 0 6px', fontSize: '1.6rem', fontWeight: 950 }}>{t.welcome}</h1>
        <p style={{ margin: '0 0 28px', color: 'var(--text-muted)', fontSize: '0.92rem' }}>{t.subtitle}</p>

        {phase === 'native' && (
          <>
            <h2 style={{ margin: '0 0 16px', fontSize: '1.1rem', fontWeight: 800 }}>{t.pickNative}</h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8, textAlign: 'left', marginBottom: 24 }}>
              {NATIVE_LANGS.map(code => (
                <button key={code} onClick={() => setNativeLang(code)} style={langBtnStyle(nativeLang === code)}>
                  {LANGUAGE_NAMES[lang][code]}
                </button>
              ))}
            </div>
            <button onClick={() => setPhase('target')} style={{ padding: '10px 32px', borderRadius: 12, border: 'none', background: 'var(--accent)', color: '#fff', fontSize: '0.9rem', fontWeight: 700, cursor: 'pointer' }}>
              {t.next} →
            </button>
          </>
        )}

        {phase === 'target' && (
          <>
            <h2 style={{ margin: '0 0 16px', fontSize: '1.1rem', fontWeight: 800 }}>{t.pickTarget}</h2>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8, textAlign: 'left', marginBottom: 24 }}>
              {availableTargets.map(code => (
                <button key={code} onClick={() => setTargetLang(code)} style={langBtnStyle(targetLang === code)}>
                  {LANGUAGE_NAMES[lang][code]}
                </button>
              ))}
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 12 }}>
              <button onClick={() => setPhase('native')} style={{ padding: '10px 24px', borderRadius: 12, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-muted)', fontSize: '0.9rem', fontWeight: 700, cursor: 'pointer' }}>
                ← {t.back}
              </button>
              <button onClick={handleFinish} disabled={saving} style={{ padding: '10px 32px', borderRadius: 12, border: 'none', background: 'var(--accent)', color: '#fff', fontSize: '0.9rem', fontWeight: 700, cursor: 'pointer', opacity: saving ? 0.5 : 1 }}>
                {saving ? '...' : t.start}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

// ---- Guide stepper ----

const STEP_ICONS = ['🗂️', '📥', '🖱️', '📝', '✍️', '�️', '��', '📊', '⚙️', '☁️', '❤️']

interface GuidePanelProps {
  lang: AppLang
  settings?: Settings
  decks?: Deck[]
  onSettingsChange?: (s: Settings) => void
}

export default function GuidePanel({ lang, onSettingsChange }: GuidePanelProps) {
  const [onboardingDone, setOnboardingDone] = useState<boolean | null>(null)
  const [step, setStep] = useState(0)

  useEffect(() => {
    getEngagementState().then(s => setOnboardingDone(s.onboardingDone))
  }, [])

  const handleOnboardingDone = useCallback(() => {
    setOnboardingDone(true)
    if (onSettingsChange) {
      import('../shared/storage').then(({ getSettings }) => getSettings().then(s => onSettingsChange(s)))
    }
  }, [onSettingsChange])

  if (onboardingDone === null) return null

  if (!onboardingDone) {
    return <OnboardingFlow lang={lang} onDone={handleOnboardingDone} />
  }

  const _t = getT(lang).guide
  const content = buildContent(_t, lang)
  const sections = content.sections
  const current = sections[step]

  const isFormatTip = (tip: string) =>
    tip.startsWith(getT('en').guide.formatTipPrefix) || tip.startsWith(getT('vi').guide.formatTipPrefix)

  return (
    <div style={{ display: 'flex', gap: 0, maxWidth: 980, width: '100%', margin: '0 auto' }}>

      {/* ---- Sidebar ---- */}
      <nav style={{
        width: 200,
        flexShrink: 0,
        position: 'sticky',
        top: 0,
        alignSelf: 'flex-start',
        paddingRight: 16,
        borderRight: '1px solid var(--border)',
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
      }}>
        <div style={{ padding: '4px 12px 12px', fontWeight: 950, fontSize: '0.95rem', letterSpacing: '-0.01em' }}>
          {_t.title}
        </div>
        {sections.map((s, i) => (
          <button
            key={s.id}
            onClick={() => setStep(i)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              width: '100%',
              padding: '8px 12px',
              background: step === i ? 'color-mix(in srgb, var(--accent) 14%, var(--surface))' : 'transparent',
              border: 'none',
              borderRadius: 10,
              color: step === i ? 'var(--accent)' : 'var(--text-muted)',
              fontWeight: step === i ? 700 : 500,
              fontSize: '0.78rem',
              cursor: 'pointer',
              textAlign: 'left',
              transition: 'background-color 0.15s, color 0.15s, border-color 0.15s',
              lineHeight: 1.35,
            }}
          >
            <span style={{ fontSize: '0.82rem', width: 20, textAlign: 'center', flexShrink: 0 }}>{STEP_ICONS[i] ?? '📖'}</span>
            <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.title}</span>
          </button>
        ))}
        <div style={{ marginTop: 'auto', padding: '16px 12px 4px', fontSize: '0.68rem', color: 'var(--text-muted)', opacity: 0.6 }}>
          {step + 1} / {sections.length}
        </div>
      </nav>

      {/* ---- Content: single card ---- */}
      <div style={{ flex: 1, minWidth: 0, paddingLeft: 24 }}>
        <article style={{ ...cardStyle, padding: '0 28px 20px', overflow: 'visible' }}>
          {/* Sticky top navigation */}
          <div style={{ position: 'sticky', top: 0, zIndex: 5, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: '16px 0 14px', marginBottom: 10, borderBottom: '1px solid var(--border)', background: 'linear-gradient(160deg, color-mix(in srgb, var(--surface-soft) 90%, #38bdf8 7%), color-mix(in srgb, var(--surface) 94%, #1e3a8a 6%))' }}>
            <button
              onClick={() => setStep(s => Math.max(0, s - 1))}
              disabled={step === 0}
              style={{
                padding: '8px 18px',
                borderRadius: 10,
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                color: step === 0 ? 'var(--border)' : 'var(--text-muted)',
                fontSize: '0.82rem',
                fontWeight: 700,
                cursor: step === 0 ? 'default' : 'pointer',
                transition: 'background-color 0.15s, color 0.15s, border-color 0.15s',
              }}
            >
              ← {_t.previous}
            </button>

            <div style={{ display: 'flex', gap: 5, flex: 1, justifyContent: 'center', minWidth: 0 }}>
              {sections.map((section, i) => (
                <span
                  key={`step-${section.title}`}
                  onClick={() => setStep(i)}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setStep(i) } }}
                  role="button"
                  tabIndex={0}
                  aria-label={`${_t.step} ${i + 1}: ${section.title}`}
                  title={`${_t.step} ${i + 1}: ${section.title}`}
                  style={{
                    width: i === step ? 20 : 8,
                    height: 8,
                    borderRadius: 4,
                    background: i === step ? 'var(--accent)' : 'color-mix(in srgb, var(--text-muted) 30%, transparent)',
                    cursor: 'pointer',
                    transition: 'background-color 0.2s, transform 0.2s',
                    flexShrink: 0,
                  }}
                />
              ))}
            </div>

            <button
              onClick={() => setStep(s => Math.min(sections.length - 1, s + 1))}
              disabled={step === sections.length - 1}
              style={{
                padding: '8px 18px',
                borderRadius: 10,
                border: 'none',
                background: step === sections.length - 1 ? 'var(--surface)' : 'var(--accent)',
                color: step === sections.length - 1 ? 'var(--border)' : '#fff',
                fontSize: '0.82rem',
                fontWeight: 700,
                cursor: step === sections.length - 1 ? 'default' : 'pointer',
                transition: 'background-color 0.15s, color 0.15s, border-color 0.15s',
              }}
            >
              {_t.next} →
            </button>
          </div>

          {/* Eyebrow + step indicator */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <span style={pillStyle}>{current.eyebrow}</span>
            <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', fontWeight: 600 }}>
              {_t.step} {step + 1} / {sections.length}
            </span>
          </div>

          {/* Title + description */}
          <h2 style={{ margin: '0 0 8px', fontSize: '1.4rem', lineHeight: 1.2, fontWeight: 950 }}>{current.title}</h2>
          <p style={{ margin: '0 0 18px', color: 'var(--text-muted)', lineHeight: 1.7, fontSize: '0.9rem' }}>{current.description}</p>

          {/* Steps */}
          <div style={{ display: 'grid', gap: 8, marginBottom: 16 }}>
            {current.steps.map((s, i) => (
              <div key={s} style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                <span style={{ flex: '0 0 auto', width: 22, height: 22, borderRadius: 8, display: 'grid', placeItems: 'center', background: 'color-mix(in srgb, var(--accent) 14%, transparent)', color: 'var(--accent)', fontWeight: 900, fontSize: '0.72rem' }}>{i + 1}</span>
                <span style={{ color: 'var(--text)', fontSize: '0.86rem', lineHeight: 1.55 }}>{s}</span>
              </div>
            ))}
          </div>

          {/* Tips */}
          {current.tips.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 20 }}>
              {current.tips.map((tip) => (
                isFormatTip(tip) ? (
                  <div
                    key={tip}
                    style={{
                      flex: '1 1 100%',
                      padding: '12px 14px',
                      borderRadius: 14,
                      border: '2px solid color-mix(in srgb, var(--accent) 50%, var(--border))',
                      background: 'linear-gradient(135deg, color-mix(in srgb, var(--accent) 18%, var(--surface)), color-mix(in srgb, #38bdf8 14%, var(--surface-soft)))',
                      color: 'var(--accent)',
                      fontSize: '0.95rem',
                      fontWeight: 950,
                      lineHeight: 1.45,
                    }}
                  >
                    {tip}
                  </div>
                ) : (
                  <MiniButton key={tip} tone="accent">{tip}</MiniButton>
                )
              ))}
            </div>
          )}

          {/* Mockup */}
          {current.mockup && (
            <div style={{ marginBottom: 18 }}>
              {current.mockup}
            </div>
          )}

        </article>
      </div>
    </div>
  )
}
