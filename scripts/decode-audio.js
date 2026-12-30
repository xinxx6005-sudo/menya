/**
 * 把仓库里以 Base64 文本形式保存的预制音频还原成 mp3/wav 文件。
 * 音频用 .b64 文本保存是为了能通过只支持文本的通道推送到 GitHub；
 * Render 构建时会自动运行本脚本（见 render.yaml 的 buildCommand）。
 * 本地克隆仓库后，手动运行一次：node scripts/decode-audio.js
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const AUDIO_DIR = path.join(ROOT_DIR, 'public', 'audio')

let decoded = 0
let skipped = 0

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(full)
    } else if (entry.name.endsWith('.b64')) {
      const out = full.slice(0, -'.b64'.length)
      if (fs.existsSync(out) && fs.statSync(out).size > 200) {
        skipped += 1
        continue
      }
      const buf = Buffer.from(fs.readFileSync(full, 'utf-8').trim(), 'base64')
      fs.writeFileSync(out, buf)
      decoded += 1
    }
  }
}

if (fs.existsSync(AUDIO_DIR)) walk(AUDIO_DIR)
console.log(`音频还原完成：新还原 ${decoded} 个，已存在跳过 ${skipped} 个`)
