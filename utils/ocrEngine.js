/**
 * 听写词拍照识别引擎
 * - 默认免费模式：调用 Windows 原生中文 OCR（zh-Hans-CN），结合字框间距切分 + Intl.Segmenter 中文分词清洗
 * - 扩展预留：后续若配置 VISION_API_KEY，可扩展接入视觉大模型进一步提高手写/歪斜图精度
 */

import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { pinyin } from 'pinyin-pro'
import { ROOT_DIR } from './audioPaths.js'

const execFileAsync = promisify(execFile)
const WIN_OCR_SCRIPT = path.join(ROOT_DIR, 'scripts', 'win-ocr.ps1')

const zhSegmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('zh-CN', { granularity: 'word' })
    : null

const LINE_NOISE_PATTERNS = [
  /^第[一二三四五六七八九十百\d]+[单课组节页]/,
  /^(词语表|生字表|写字表|识字表|语文园地|日积月累|听写|默写|三年级|上册|下册|目录)$/
]

function isChineseToken(str) {
  return /^[\u4e00-\u9fa5]+$/.test(str)
}

function isNoiseText(rawText) {
  const compact = String(rawText || '').replace(/\s+/g, '')
  if (!compact) return true
  return LINE_NOISE_PATTERNS.some((re) => re.test(compact))
}

function segmentLongChunk(chunk) {
  if (chunk.length <= 4) return [chunk]
  if (zhSegmenter) {
    const segs = []
    for (const seg of zhSegmenter.segment(chunk)) {
      const s = seg.segment.replace(/[^\u4e00-\u9fa5]/g, '')
      if (s) segs.push(s)
    }
    if (segs.length > 1) return segs
  }
  // 兜底按 2 字切分
  const fallback = []
  for (let i = 0; i < chunk.length; i += 2) {
    fallback.push(chunk.slice(i, i + 2))
  }
  return fallback
}

/**
 * 将 Windows OCR 识别出的单行字框按水平间距合并为独立词语，再结合中文分词清洗杂字
 */
function extractWordsFromLines(lines = []) {
  const results = []
  const seen = new Set()

  const pushCandidate = (raw) => {
    const cleaned = String(raw || '').replace(/[^\u4e00-\u9fa5]/g, '').trim()
    if (!cleaned || isNoiseText(cleaned)) return

    const pieces = cleaned.length > 4 ? segmentLongChunk(cleaned) : [cleaned]
    for (const p of pieces) {
      if (!p || p.length < 1 || p.length > 6) continue
      if (isNoiseText(p)) continue
      if (seen.has(p)) continue
      seen.add(p)
      results.push(p)
    }
  }

  for (const line of lines) {
    // 整行本身就是标题/课号/页码（如 "词语表"、"第 1 课"）时整行跳过
    if (isNoiseText(line.text)) continue

    const tokens = Array.isArray(line.words) ? line.words : []
    if (tokens.length === 0) {
      const parts = String(line.text || '').split(/[\s,，、。;；:：|/\\]+/)
      parts.forEach(pushCandidate)
      continue
    }

    const hanTokens = tokens
      .map((t) => ({
        ...t,
        clean: String(t.text || '').replace(/[^\u4e00-\u9fa5]/g, '')
      }))
      .filter((t) => t.clean.length > 0)
      .sort((a, b) => a.x - b.x)

    if (hanTokens.length === 0) continue

    const charWidths = hanTokens.map((t) => (t.w > 0 ? t.w / t.clean.length : t.h || 20))
    const avgCharWidth =
      charWidths.reduce((sum, v) => sum + v, 0) / Math.max(charWidths.length, 1)
    const gapThreshold = Math.max(avgCharWidth * 0.38, 6)

    let currentWord = hanTokens[0].clean
    let prevRight = hanTokens[0].x + hanTokens[0].w

    for (let i = 1; i < hanTokens.length; i++) {
      const cur = hanTokens[i]
      const gap = cur.x - prevRight
      if (gap >= gapThreshold) {
        pushCandidate(currentWord)
        currentWord = cur.clean
      } else {
        currentWord += cur.clean
      }
      prevRight = Math.max(prevRight, cur.x + cur.w)
    }
    pushCandidate(currentWord)
  }

  return results
}

export function attachPinyin(wordList = []) {
  const seen = new Set()
  const out = []
  for (const raw of wordList) {
    const word = String(raw || '').replace(/[^\u4e00-\u9fa5]/g, '').trim()
    if (!word || !isChineseToken(word) || seen.has(word)) continue
    seen.add(word)
    const py = pinyin(word, { toneType: 'symbol', separator: ' ' })
    out.push({ word, pinyin: py })
  }
  return out
}

export async function recognizeChineseWordsFromImage(imagePath) {
  if (process.platform !== 'win32') {
    throw new Error('拍照 OCR 目前依赖 Windows 本地识别，云端 Linux 部署暂不支持此功能')
  }
  const { stdout } = await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', WIN_OCR_SCRIPT, imagePath],
    {
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024,
      encoding: 'utf-8'
    }
  )

  const trimmed = String(stdout || '').trim()
  if (!trimmed) {
    return { engine: 'windows-ocr', words: [], rawLines: [] }
  }

  const parsed = JSON.parse(trimmed)
  const rawLines = (parsed.lines || []).map((l) => l.text)
  const extracted = extractWordsFromLines(parsed.lines || [])
  const words = attachPinyin(extracted)

  return {
    engine: 'windows-ocr',
    words,
    rawLines
  }
}
