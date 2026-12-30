import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const ROOT_DIR = path.resolve(__dirname, '..')
export const DATA_DIR = path.join(ROOT_DIR, 'data')
export const AUDIO_DIR = path.join(ROOT_DIR, 'public', 'audio')

function findExistingExt(relNoExt) {
  for (const ext of ['.mp3', '.wav']) {
    const abs = path.join(AUDIO_DIR, `${relNoExt}${ext}`)
    if (fs.existsSync(abs) && fs.statSync(abs).size > 200) {
      return `/audio/${relNoExt.replace(/\\/g, '/')}${ext}`
    }
  }
  return ''
}

export function getChineseWordAudioRel(lessonId, idx) {
  return `zh/${lessonId}-${idx}-word`
}

export function getChineseContextAudioRel(lessonId, idx) {
  return `zh/${lessonId}-${idx}-ctx`
}

export function getEnglishWordAudioRel(unitId, idx) {
  return `en/${unitId}-${idx}`
}

export function getEnglishDialogueAudioRel(unitId, dlgIdx, lineIdx) {
  return `en/${unitId}-dlg-${dlgIdx}-${lineIdx}`
}

export function getCustomChineseWordAudioRel(hashKey) {
  return `custom/zh-${hashKey}`
}

export function resolveChineseWordAudioUrl(lessonId, idx) {
  return findExistingExt(getChineseWordAudioRel(lessonId, idx))
}

export function resolveChineseContextAudioUrl(lessonId, idx) {
  return findExistingExt(getChineseContextAudioRel(lessonId, idx))
}

export function resolveEnglishWordAudioUrl(unitId, idx) {
  return findExistingExt(getEnglishWordAudioRel(unitId, idx))
}

export function resolveEnglishDialogueAudioUrl(unitId, dlgIdx, lineIdx) {
  return findExistingExt(getEnglishDialogueAudioRel(unitId, dlgIdx, lineIdx))
}

export function resolveCustomChineseWordAudioUrl(hashKey) {
  return findExistingExt(getCustomChineseWordAudioRel(hashKey))
}
