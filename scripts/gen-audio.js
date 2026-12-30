/**
 * 预制语音批量生成脚本（符合 MVP v1.1 PRD §6：预先生成并试听，不做小程序内实时合成）
 * - 默认只生成当前 enabled=true 的课时/单元缺失音频，传入 --all 生成全册音频
 * - 传入 --id <lessonId/unitId> 可仅生成指定课时的音频
 * - 优先使用微软自然语音 msedge-tts（zh-CN-XiaoxiaoNeural / en-US-JennyNeural）输出 MP3
 * - 若当前网络无法连接 Edge TTS，自动降级为 Windows 内置 SpeechSynthesizer 离线生成 WAV
 */

import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts'
import {
  DATA_DIR,
  AUDIO_DIR,
  getChineseWordAudioRel,
  getChineseContextAudioRel,
  getEnglishWordAudioRel,
  getEnglishDialogueAudioRel,
  resolveChineseWordAudioUrl,
  resolveChineseContextAudioUrl,
  resolveEnglishWordAudioUrl,
  resolveEnglishDialogueAudioUrl
} from '../utils/audioPaths.js'

const execFileAsync = promisify(execFile)

function readJson(name) {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), 'utf-8'))
}

async function synthWithEdgeTts(text, voice, outMp3Path) {
  fs.mkdirSync(path.dirname(outMp3Path), { recursive: true })
  const tts = new MsEdgeTTS()
  await tts.setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3)
  const { audioStream } = tts.toStream(text)
  const chunks = []
  await new Promise((resolve, reject) => {
    audioStream.on('data', (chunk) => chunks.push(chunk))
    audioStream.on('end', resolve)
    audioStream.on('error', reject)
  })
  const buf = Buffer.concat(chunks)
  if (buf.length < 200) {
    throw new Error('Edge TTS returned empty audio buffer')
  }
  fs.writeFileSync(outMp3Path, buf)
}

async function synthWithWindowsOffline(text, lang, outWavPath) {
  fs.mkdirSync(path.dirname(outWavPath), { recursive: true })
  const safeText = text.replace(/'/g, "''")
  const safeOut = outWavPath.replace(/'/g, "''")
  const cultureFilter = lang === 'en' ? 'en-' : 'zh-'
  const psScript = `
Add-Type -AssemblyName System.Speech
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice = $synth.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like '${cultureFilter}*' } | Select-Object -First 1
if ($voice) { $synth.SelectVoice($voice.VoiceInfo.Name) }
$synth.Rate = -1
$synth.SetOutputToWaveFile('${safeOut}')
$synth.Speak('${safeText}')
$synth.Dispose()
`
  await execFileAsync('powershell.exe', ['-NoProfile', '-Command', psScript], { timeout: 20000 })
}

let preferOffline = false

export async function generateOneClip({ text, lang, relNoExt, force = false }) {
  const mp3Path = path.join(AUDIO_DIR, `${relNoExt}.mp3`)
  const wavPath = path.join(AUDIO_DIR, `${relNoExt}.wav`)
  if (!force) {
    if (fs.existsSync(mp3Path) && fs.statSync(mp3Path).size > 200) return { skipped: true }
    if (fs.existsSync(wavPath) && fs.statSync(wavPath).size > 200) return { skipped: true }
  }

  const voice = lang === 'en' ? 'en-US-JennyNeural' : 'zh-CN-XiaoxiaoNeural'
  if (!preferOffline) {
    try {
      await synthWithEdgeTts(text, voice, mp3Path)
      return { generated: true, engine: 'edge-tts', file: mp3Path }
    } catch (err) {
      if (process.platform !== 'win32') throw err
      console.warn(`[WARN] Edge TTS 不可用（${err.message}），切换 Windows 离线语音合成...`)
      preferOffline = true
    }
  }

  if (process.platform !== 'win32') {
    throw new Error('Edge TTS 不可用，且云端 Linux 环境没有 Windows 离线语音合成')
  }
  await synthWithWindowsOffline(text, lang, wavPath)
  return { generated: true, engine: 'windows-offline', file: wavPath }
}

export async function collectAndGenerate({ all = false, targetId = '', force = false } = {}) {
  const chinese = readJson('chinese.json')
  const english = readJson('english.json')
  const jobs = []

  for (const lesson of chinese.lessons) {
    if (targetId && lesson.id !== targetId) continue
    if (!targetId && !all && !lesson.enabled) continue
    lesson.words.forEach((w, idx) => {
      if (force || !resolveChineseWordAudioUrl(lesson.id, idx)) {
        jobs.push({
          label: `${lesson.id} 词: ${w.word}`,
          text: w.word,
          lang: 'zh',
          relNoExt: getChineseWordAudioRel(lesson.id, idx)
        })
      }
      if (w.context && (force || !resolveChineseContextAudioUrl(lesson.id, idx))) {
        jobs.push({
          label: `${lesson.id} 语境: ${w.context}`,
          text: `${w.word}，${w.context}的${w.word}`,
          lang: 'zh',
          relNoExt: getChineseContextAudioRel(lesson.id, idx)
        })
      }
    })
  }

  for (const unit of english.units) {
    if (targetId && unit.id !== targetId) continue
    if (!targetId && !all && !unit.enabled) continue
    unit.words.forEach((w, idx) => {
      if (force || !resolveEnglishWordAudioUrl(unit.id, idx)) {
        jobs.push({
          label: `${unit.id} 词: ${w.word}`,
          text: w.word,
          lang: 'en',
          relNoExt: getEnglishWordAudioRel(unit.id, idx)
        })
      }
    })
    ;(unit.dialogues || []).forEach((dlg, dIdx) => {
      ;(dlg.lines || []).forEach((line, lIdx) => {
        if (line.en && (force || !resolveEnglishDialogueAudioUrl(unit.id, dIdx, lIdx))) {
          jobs.push({
            label: `${unit.id} 会话${dIdx + 1}-${lIdx + 1}`,
            text: line.en,
            lang: 'en',
            relNoExt: getEnglishDialogueAudioRel(unit.id, dIdx, lIdx)
          })
        }
      })
    })
  }

  let generated = 0
  let skipped = 0
  let failed = 0

  // 控制并发为 3，兼顾速度与稳定性
  const concurrency = 3
  let cursor = 0

  async function worker() {
    while (cursor < jobs.length) {
      const job = jobs[cursor++]
      try {
        const res = await generateOneClip({ ...job, force })
        if (res.skipped) skipped++
        else generated++
      } catch (e) {
        failed++
        console.error(`[FAIL] ${job.label}:`, e.message)
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(jobs.length, 1)) }, worker))

  return { totalJobs: jobs.length, generated, skipped, failed }
}

// 作为 CLI 直接执行
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)
if (isMain) {
  const args = process.argv.slice(2)
  const all = args.includes('--all')
  const force = args.includes('--force')
  const idIdx = args.indexOf('--id')
  const targetId = idIdx >= 0 ? args[idIdx + 1] : ''

  console.log(`开始生成预制语音（范围：${targetId || (all ? '全册' : '当前已开放课时')}）...`)
  collectAndGenerate({ all, targetId, force }).then((summary) => {
    console.log('语音生成完成：', summary)
    if (summary.failed > 0) process.exit(1)
  })
}
