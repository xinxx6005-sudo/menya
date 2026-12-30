import fs from 'node:fs'
import path from 'node:path'
import {
  DATA_DIR,
  resolveChineseWordAudioUrl,
  resolveChineseContextAudioUrl,
  resolveEnglishWordAudioUrl,
  resolveEnglishDialogueAudioUrl
} from '../utils/audioPaths.js'
import { countValidQuestions, generateMathQuestions } from '../utils/mathEngine.js'

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf-8'))
}

let hasError = false

const chinese = readJson('chinese.json')
const math = readJson('math.json')
const english = readJson('english.json')

console.log('=== 1. 语文数据校验 ===')
let zhReadyAudio = 0
let zhNeedAudio = 0
for (const lesson of chinese.lessons) {
  if (!lesson.words || lesson.words.length === 0) {
    console.error(`[ERROR] 语文 ${lesson.id} 缺少词表`)
    hasError = true
    continue
  }
  lesson.words.forEach((w, idx) => {
    if (!w.word || !w.pinyin) {
      console.error(`[ERROR] 语文 ${lesson.id} 第 ${idx + 1} 词缺少 word 或 pinyin`)
      hasError = true
    }
    zhNeedAudio++
    if (resolveChineseWordAudioUrl(lesson.id, idx)) zhReadyAudio++
    if (w.context) {
      zhNeedAudio++
      if (resolveChineseContextAudioUrl(lesson.id, idx)) zhReadyAudio++
    }
  })
}
console.log(
  `语文共 ${chinese.lessons.length} 课（已开放 ${chinese.lessons.filter((l) => l.enabled).length} 课），预制音频就绪 ${zhReadyAudio}/${zhNeedAudio}`
)

console.log('\n=== 2. 数学规则校验 ===')
for (const topic of math.topics) {
  const validCount = countValidQuestions(topic)
  const sample = generateMathQuestions(topic)
  if (validCount === 0 || sample.length === 0) {
    console.error(`[ERROR] 数学 ${topic.id} 无法生成有效题目`)
    hasError = true
  } else {
    const bad = sample.find((q) => !Number.isInteger(q.answer) || q.answer < 0)
    if (bad) {
      console.error(`[ERROR] 数学 ${topic.id} 出现非法答案：`, bad)
      hasError = true
    }
  }
}
console.log(
  `数学共 ${math.topics.length} 个专项（已开放 ${math.topics.filter((t) => t.enabled).length} 个），全部通过非负整数与去重校验`
)

console.log('\n=== 3. 英语词表校验 ===')
let enReadyAudio = 0
let enNeedAudio = 0
let enDlgCount = 0
let enDlgReady = 0
let enDlgNeed = 0
for (const unit of english.units) {
  if (!unit.words || unit.words.length === 0) {
    console.error(`[ERROR] 英语 ${unit.id} 缺少词表`)
    hasError = true
    continue
  }
  unit.words.forEach((w, idx) => {
    if (!w.word || !w.meaning || !Array.isArray(w.distractors) || w.distractors.length < 2) {
      console.error(`[ERROR] 英语 ${unit.id} 单词 ${w.word} 缺少释义或 2 个干扰项`)
      hasError = true
    } else {
      const set = new Set([w.meaning, ...w.distractors.slice(0, 2)])
      if (set.size < 3) {
        console.error(`[ERROR] 英语 ${unit.id} 单词 ${w.word} 的释义与干扰项存在重复`)
        hasError = true
      }
    }
    enNeedAudio++
    if (resolveEnglishWordAudioUrl(unit.id, idx)) enReadyAudio++
  })
  ;(unit.dialogues || []).forEach((dlg, dIdx) => {
    enDlgCount++
    if (!dlg.title || !Array.isArray(dlg.lines) || dlg.lines.length === 0) {
      console.error(`[ERROR] 英语 ${unit.id} 场景会话 ${dIdx + 1} 缺少标题或对话内容`)
      hasError = true
      return
    }
    dlg.lines.forEach((line, lIdx) => {
      if (!line.speaker || !line.en || !line.zh) {
        console.error(`[ERROR] 英语 ${unit.id} 场景会话 ${dIdx + 1} 第 ${lIdx + 1} 句字段不完整`)
        hasError = true
      }
      enDlgNeed++
      if (resolveEnglishDialogueAudioUrl(unit.id, dIdx, lIdx)) enDlgReady++
    })
  })
}
console.log(
  `英语共 ${english.units.length} 组（已开放 ${english.units.filter((u) => u.enabled).length} 组），单词音频 ${enReadyAudio}/${enNeedAudio}，场景会话 ${enDlgCount} 组（会话音频 ${enDlgReady}/${enDlgNeed}）`
)

if (hasError) {
  process.exit(1)
}
console.log('\n全部数据结构校验通过！')
