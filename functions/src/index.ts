import { createHash } from 'node:crypto'
import { v2 } from '@google-cloud/translate'
import { pinyin } from 'pinyin-pro'
import { initializeApp } from 'firebase-admin/app'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { getAuth } from 'firebase-admin/auth'
import { onRequest } from 'firebase-functions/v2/https'

initializeApp()

const db = getFirestore()

const DAILY_GOOGLE_CALL_LIMIT = 30
const MAX_TEXT_LENGTH = 50
const ALLOWED_LANG_RE = /^[a-z]{2}(?:-[A-Z]{2})?$/
function getRomanization(text: string, sourceLang: string): string | undefined {
  if (sourceLang !== 'zh') return undefined
  try {
    const result = pinyin(text, { toneType: 'symbol', type: 'string' })
    return result && result !== text ? result : undefined
  } catch {
    return undefined
  }
}

interface TranslateRequestBody {
  text?: unknown
  sourceLang?: unknown
  targetLang?: unknown
}

function ymd(date = new Date()): string {
  return date.toISOString().slice(0, 10)
}

function normalizeText(text: string): string {
  return text.normalize('NFKC').trim()
}

function makeHash(sourceLang: string, targetLang: string, text: string): string {
  return createHash('sha256').update(`${sourceLang}|${targetLang}|${text}`).digest('hex')
}

function cacheDocId(sourceLang: string, targetLang: string, hash: string): string {
  return `${sourceLang}_${targetLang}_${hash}`.replace(/[^a-zA-Z0-9_-]/g, '_')
}

function usageUserDocId(uid: string, date: string): string {
  return `${uid}_${date}`.replace(/[^a-zA-Z0-9_-]/g, '_')
}

function usageLangDocId(date: string, sourceLang: string, targetLang: string): string {
  return `${date}_${sourceLang}_${targetLang}`.replace(/[^a-zA-Z0-9_-]/g, '_')
}

function isValidLanguage(value: unknown): value is string {
  return typeof value === 'string' && ALLOWED_LANG_RE.test(value)
}

function sendJson(
  response: { status: (code: number) => { json: (body: unknown) => void } },
  status: number,
  body: unknown,
): void {
  response.status(status).json(body)
}

async function verifyUid(authHeader: string | undefined): Promise<string | null> {
  const match = authHeader?.match(/^Bearer\s+(.+)$/i)
  if (!match) return null
  try {
    const decoded = await getAuth().verifyIdToken(match[1])
    return decoded.uid
  } catch {
    return null
  }
}

async function incrementUsage(input: {
  uid: string
  date: string
  sourceLang: string
  targetLang: string
  requestCount?: number
  googleCallCount?: number
  cacheHitCount?: number
  charCount?: number
  blockedCount?: number
}): Promise<void> {
  const userRef = db.collection('translationUsageByUser').doc(usageUserDocId(input.uid, input.date))
  const dailyRef = db.collection('translationUsageDaily').doc(input.date)
  const langRef = db.collection('translationUsageByLang').doc(usageLangDocId(input.date, input.sourceLang, input.targetLang))
  const activeUserRef = dailyRef.collection('activeUsers').doc(input.uid)

  const patch = {
    requestCount: FieldValue.increment(input.requestCount ?? 0),
    googleCallCount: FieldValue.increment(input.googleCallCount ?? 0),
    cacheHitCount: FieldValue.increment(input.cacheHitCount ?? 0),
    charCount: FieldValue.increment(input.charCount ?? 0),
    blockedCount: FieldValue.increment(input.blockedCount ?? 0),
    lastUsedAt: FieldValue.serverTimestamp(),
  }

  await db.batch()
    .set(userRef, { uid: input.uid, date: input.date, ...patch }, { merge: true })
    .set(dailyRef, { date: input.date, ...patch }, { merge: true })
    .set(langRef, { date: input.date, sourceLang: input.sourceLang, targetLang: input.targetLang, ...patch }, { merge: true })
    .set(activeUserRef, { uid: input.uid, lastUsedAt: FieldValue.serverTimestamp() }, { merge: true })
    .commit()
}

async function incrementAggregateUsage(input: {
  uid: string
  date: string
  sourceLang: string
  targetLang: string
  requestCount?: number
  googleCallCount?: number
  cacheHitCount?: number
  charCount?: number
  blockedCount?: number
}): Promise<void> {
  const dailyRef = db.collection('translationUsageDaily').doc(input.date)
  const langRef = db.collection('translationUsageByLang').doc(usageLangDocId(input.date, input.sourceLang, input.targetLang))
  const activeUserRef = dailyRef.collection('activeUsers').doc(input.uid)

  const patch = {
    requestCount: FieldValue.increment(input.requestCount ?? 0),
    googleCallCount: FieldValue.increment(input.googleCallCount ?? 0),
    cacheHitCount: FieldValue.increment(input.cacheHitCount ?? 0),
    charCount: FieldValue.increment(input.charCount ?? 0),
    blockedCount: FieldValue.increment(input.blockedCount ?? 0),
    lastUsedAt: FieldValue.serverTimestamp(),
  }

  await db.batch()
    .set(dailyRef, { date: input.date, ...patch }, { merge: true })
    .set(langRef, { date: input.date, sourceLang: input.sourceLang, targetLang: input.targetLang, ...patch }, { merge: true })
    .set(activeUserRef, { uid: input.uid, lastUsedAt: FieldValue.serverTimestamp() }, { merge: true })
    .commit()
}

export const translateFallback = onRequest({ cors: true, invoker: 'public' }, async (request, response): Promise<void> => {
  if (request.method === 'OPTIONS') {
    sendJson(response, 204, {})
    return
  }
  if (request.method !== 'POST') {
    sendJson(response, 405, { code: 'METHOD_NOT_ALLOWED' })
    return
  }

  const uid = await verifyUid(request.header('authorization'))
  if (!uid) {
    sendJson(response, 401, { code: 'AUTH_REQUIRED' })
    return
  }

  const body = request.body as TranslateRequestBody
  const text = typeof body.text === 'string' ? normalizeText(body.text) : ''
  const sourceLang = isValidLanguage(body.sourceLang) ? body.sourceLang : ''
  const targetLang = isValidLanguage(body.targetLang) ? body.targetLang : ''
  const date = ymd()

  if (!text || !sourceLang || !targetLang) {
    sendJson(response, 400, { code: 'INVALID_REQUEST' })
    return
  }
  if (text.length > MAX_TEXT_LENGTH) {
    await incrementUsage({ uid, date, sourceLang, targetLang, blockedCount: 1 })
    sendJson(response, 400, { code: 'TEXT_TOO_LONG', maxLength: MAX_TEXT_LENGTH })
    return
  }
  if (sourceLang === targetLang) {
    sendJson(response, 400, { code: 'SAME_LANGUAGE' })
    return
  }

  const textHash = makeHash(sourceLang, targetLang, text)
  const cacheRef = db.collection('translationCache').doc(cacheDocId(sourceLang, targetLang, textHash))
  const cacheSnap = await cacheRef.get()
  if (cacheSnap.exists) {
    const cached = cacheSnap.data() as { translatedText?: unknown; romanization?: unknown }
    const translatedText = typeof cached.translatedText === 'string' ? cached.translatedText.trim() : ''
    if (translatedText) {
      let romanization = typeof cached.romanization === 'string' ? cached.romanization.trim() : undefined
      // Backfill romanization for old cache entries that don't have it
      if (!romanization) {
        romanization = getRomanization(text, sourceLang)
        if (romanization) {
          await cacheRef.set({ romanization }, { merge: true })
        }
      }
      await cacheRef.set({ hitCount: FieldValue.increment(1), lastUsedAt: FieldValue.serverTimestamp() }, { merge: true })
      await incrementUsage({ uid, date, sourceLang, targetLang, requestCount: 1, cacheHitCount: 1 })
      sendJson(response, 200, { translatedText, romanization, source: 'cache' })
      return
    }
  }

  const userUsageRef = db.collection('translationUsageByUser').doc(usageUserDocId(uid, date))
  const allowed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(userUsageRef)
    const used = snap.exists ? Number(snap.data()?.googleCallCount ?? 0) : 0
    if (used >= DAILY_GOOGLE_CALL_LIMIT) return false
    tx.set(userUsageRef, {
      uid,
      date,
      requestCount: FieldValue.increment(1),
      googleCallCount: FieldValue.increment(1),
      charCount: FieldValue.increment(text.length),
      lastUsedAt: FieldValue.serverTimestamp(),
    }, { merge: true })
    return true
  })

  if (!allowed) {
    await incrementUsage({ uid, date, sourceLang, targetLang, blockedCount: 1 })
    sendJson(response, 429, { code: 'DAILY_TRANSLATION_LIMIT_REACHED' })
    return
  }

  try {
    const translate = new v2.Translate()
    const [translatedTextRaw] = await translate.translate(text, { from: sourceLang, to: targetLang })
    const translatedText = Array.isArray(translatedTextRaw) ? translatedTextRaw.join(' ').trim() : String(translatedTextRaw).trim()
    if (!translatedText) {
      sendJson(response, 502, { code: 'EMPTY_TRANSLATION' })
      return
    }

    // Get pinyin for Chinese text
    const romanization = getRomanization(text, sourceLang)

    await cacheRef.set({
      sourceLang,
      targetLang,
      textHash,
      translatedText,
      romanization: romanization ?? null,
      charCount: text.length,
      hitCount: 0,
      createdAt: FieldValue.serverTimestamp(),
      lastUsedAt: FieldValue.serverTimestamp(),
    }, { merge: true })

    await incrementAggregateUsage({ uid, date, sourceLang, targetLang, requestCount: 1, googleCallCount: 1, charCount: text.length })
    sendJson(response, 200, { translatedText, romanization, source: 'google' })
    return
  } catch (err) {
    console.error('Translation provider failed', {
      sourceLang,
      targetLang,
      textHash,
      error: err instanceof Error ? err.message : String(err),
    })
    sendJson(response, 502, { code: 'TRANSLATION_FAILED' })
    return
  }
})
