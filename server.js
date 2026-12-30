import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import express from 'express'
import cors from 'cors'
import multer from 'multer'
import {
  ROOT_DIR,
  DATA_DIR,
  AUDIO_DIR,
  getChineseWordAudioRel,
  getCustomChineseWordAudioRel,
  resolveChineseWordAudioUrl,
  resolveChineseContextAudioUrl,
  resolveEnglishWordAudioUrl,
  resolveEnglishDialogueAudioUrl,
  resolveCustomChineseWordAudioUrl
} from './utils/audioPaths.js'
import { countValidQuestions, generateMathQuestions } from './utils/mathEngine.js'
import { collectAndGenerate, generateOneClip } from './scripts/gen-audio.js'
import { recognizeChineseWordsFromImage, attachPinyin } from './utils/ocrEngine.js'

const PORT = Number(process.env.PORT || 3001)
// 本地开发默认只监听本机；部署平台会注入 PORT，此时默认监听所有网卡，
// 也可以用 HOST 环境变量显式覆盖。
const HOST = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1')
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || ''

const app = express()
// 部署在 Render 等反向代理之后时，让 req.protocol 能正确识别 https，
// 这样返回给小程序的音频地址也是 https。
app.set('trust proxy', true)
app.use(cors())

function isAdminAuthorized(req) {
  if (!ADMIN_TOKEN) return true
  const headerToken = req.get('x-admin-token') || ''
  const auth = req.get('authorization') || ''
  if (headerToken === ADMIN_TOKEN || auth === `Bearer ${ADMIN_TOKEN}`) return true
  if (auth.startsWith('Basic ')) {
    const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf-8')
    const password = decoded.slice(decoded.indexOf(':') + 1)
    return password === ADMIN_TOKEN
  }
  return false
}

function requireAdmin(req, res, next) {
  if (isAdminAuthorized(req)) return next()
  res.set('WWW-Authenticate', 'Basic realm="xingya-admin"')
  return res.status(401).json({ error: '需要管理员口令' })
}
app.use(express.json({ limit: '2mb' }))

fs.mkdirSync(AUDIO_DIR, { recursive: true })
const TMP_UPLOAD_DIR = path.join(ROOT_DIR, 'tmp_uploads')
fs.mkdirSync(TMP_UPLOAD_DIR, { recursive: true })

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, TMP_UPLOAD_DIR),
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname || '') || '.jpg'
      cb(null, `ocr-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`)
    }
  }),
  limits: { fileSize: 10 * 1024 * 1024 }
})

app.use('/audio', express.static(AUDIO_DIR))

function readJson(filename) {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, filename), 'utf-8'))
}

function writeJson(filename, data) {
  data.updatedAt = new Date().toISOString().slice(0, 10)
  fs.writeFileSync(path.join(DATA_DIR, filename), JSON.stringify(data, null, 2) + '\n', 'utf-8')
}

function enrichChineseLesson(lesson, baseUrl) {
  let audioReady = 0
  let audioTotal = 0
  const words = lesson.words.map((w, idx) => {
    const wordRel = resolveChineseWordAudioUrl(lesson.id, idx)
    const ctxRel = w.context ? resolveChineseContextAudioUrl(lesson.id, idx) : ''
    audioTotal += 1 + (w.context ? 1 : 0)
    if (wordRel) audioReady += 1
    if (w.context && ctxRel) audioReady += 1
    return {
      ...w,
      wordAudioUrl: wordRel ? `${baseUrl}${wordRel}` : '',
      contextAudioUrl: ctxRel ? `${baseUrl}${ctxRel}` : ''
    }
  })
  return {
    ...lesson,
    wordCount: words.length,
    audioReady,
    audioTotal,
    words
  }
}

function enrichEnglishUnit(unit, baseUrl) {
  let audioReady = 0
  let audioTotal = 0
  let validQuizCount = 0
  const words = unit.words.map((w, idx) => {
    const rel = resolveEnglishWordAudioUrl(unit.id, idx)
    audioTotal += 1
    if (rel) audioReady += 1
    const distractors = Array.isArray(w.distractors) ? w.distractors.slice(0, 2) : []
    const isValidQuiz =
      Boolean(w.meaning) &&
      distractors.length >= 2 &&
      new Set([w.meaning, ...distractors]).size === 3
    if (isValidQuiz) validQuizCount += 1
    return {
      ...w,
      distractors,
      isValidQuiz,
      audioUrl: rel ? `${baseUrl}${rel}` : ''
    }
  })

  const dialogues = (unit.dialogues || []).map((dlg, dIdx) => ({
    ...dlg,
    lines: (dlg.lines || []).map((line, lIdx) => {
      const rel = resolveEnglishDialogueAudioUrl(unit.id, dIdx, lIdx)
      audioTotal += 1
      if (rel) audioReady += 1
      return {
        ...line,
        audioUrl: rel ? `${baseUrl}${rel}` : ''
      }
    })
  }))

  return {
    ...unit,
    wordCount: words.length,
    dialogueCount: dialogues.length,
    validQuizCount,
    audioReady,
    audioTotal,
    words,
    dialogues
  }
}

function getBaseUrl(req) {
  return `${req.protocol}://${req.get('host')}`
}

// ==========================================
// 1. 微信小程序只读接口（严格遵循 MVP v1.1 PRD）
// ==========================================

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, service: 'xingya-tongbulian-backend', time: new Date().toISOString() })
})

app.get('/api/meta', (_req, res) => {
  const meta = readJson('meta.json')
  const chinese = readJson('chinese.json')
  const math = readJson('math.json')
  const english = readJson('english.json')

  const openZh = chinese.lessons.filter((l) => l.enabled && l.words.length > 0)
  const openMath = math.topics.filter((t) => t.enabled && countValidQuestions(t) > 0)
  const openEn = english.units.filter((u) => u.enabled && u.words.length > 0)

  const latestZh = openZh[openZh.length - 1]
  const latestMath = openMath[openMath.length - 1]
  const latestEn = openEn[openEn.length - 1]

  const subjects = {
    chinese: {
      ...meta.subjects.chinese,
      openCount: openZh.length,
      highlightLine1: latestZh ? latestZh.lessonNo : '暂未开放',
      highlightLine2: latestZh
        ? latestZh.title.replace(latestZh.lessonNo, '').trim()
        : '请在后台开启课时'
    },
    math: {
      ...meta.subjects.math,
      openCount: openMath.length,
      highlightLine1: latestMath ? `第${latestMath.unitNo}单元` : '暂未开放',
      highlightLine2: latestMath ? latestMath.title : '请在后台开启专项'
    },
    english: {
      ...meta.subjects.english,
      openCount: openEn.length,
      highlightLine1: latestEn ? latestEn.unitCode : '暂未开放',
      highlightLine2: latestEn
        ? latestEn.title.replace(latestEn.unitCode, '').trim()
        : '请在后台开启单元'
    }
  }

  res.json({
    region: meta.region,
    schoolSystem: meta.schoolSystem,
    gradeLabel: meta.gradeLabel,
    slogan: meta.slogan,
    subjects
  })
})

app.get('/api/catalog/:subject', (req, res) => {
  const { subject } = req.params
  const meta = readJson('meta.json')

  if (subject === 'chinese') {
    const data = readJson('chinese.json')
    const items = data.lessons
      .filter((l) => l.enabled && Array.isArray(l.words) && l.words.length > 0)
      .map((l) => ({
        id: l.id,
        unitNo: l.unitNo,
        unitTitle: l.unitTitle,
        lessonNo: l.lessonNo,
        title: l.title,
        shortTitle: l.shortTitle,
        groupLabel: l.groupLabel || '',
        wordCount: l.words.length
      }))
    return res.json({
      subject: 'chinese',
      version: data.version,
      meta: meta.subjects.chinese,
      items
    })
  }

  if (subject === 'math') {
    const data = readJson('math.json')
    const items = data.topics
      .filter((t) => t.enabled && countValidQuestions(t) > 0)
      .map((t) => ({
        id: t.id,
        unitNo: t.unitNo,
        unitTitle: t.unitTitle,
        title: t.title,
        desc: t.desc,
        count: Math.min(t.count || 10, countValidQuestions(t))
      }))
    return res.json({
      subject: 'math',
      version: data.version,
      meta: meta.subjects.math,
      items
    })
  }

  if (subject === 'english') {
    const data = readJson('english.json')
    const baseUrl = getBaseUrl(req)
    const items = data.units
      .filter((u) => u.enabled)
      .map((u) => enrichEnglishUnit(u, baseUrl))
      .filter((u) => u.validQuizCount > 0)
      .map((u) => ({
        id: u.id,
        unitNo: u.unitNo,
        unitCode: u.unitCode,
        unitTitle: u.unitTitle,
        title: u.title,
        wordCount: u.wordCount,
        dialogueCount: u.dialogueCount || 0
      }))
    return res.json({
      subject: 'english',
      version: data.version,
      meta: meta.subjects.english,
      items
    })
  }

  return res.status(400).json({ error: '未知科目' })
})

app.get('/api/chinese/:id', (req, res) => {
  const data = readJson('chinese.json')
  const lesson = data.lessons.find((l) => l.id === req.params.id)
  if (!lesson) return res.status(404).json({ error: '未找到该语文课时' })
  res.json(enrichChineseLesson(lesson, getBaseUrl(req)))
})

// 拍照上传识别听写词语（识别后立即清理原图，不留存照片）
app.post('/api/chinese/ocr', upload.single('image'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: '请先选择或拍摄一张包含词语的图片' })
  }
  const filePath = req.file.path
  try {
    const result = await recognizeChineseWordsFromImage(filePath)
    res.json({
      ok: true,
      engine: result.engine,
      words: result.words,
      rawLines: result.rawLines
    })
  } catch (err) {
    console.error('[OCR ERROR]', err)
    res.status(500).json({ error: err.message || '图片识别失败，请换一张更清晰的照片重试' })
  } finally {
    fs.unlink(filePath, () => {})
  }
})

function shuffleArray(list) {
  const arr = [...list]
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[arr[i], arr[j]] = [arr[j], arr[i]]
  }
  return arr
}

// 根据核对后的词表生成预制语音并返回听写 JSON（支持随机打乱与可选保存到语文目录）
app.post('/api/chinese/custom-dictation', async (req, res) => {
  try {
    const {
      title = '',
      words: rawWords = [],
      saveToCatalog = false,
      shuffle = true
    } = req.body || {}

    if (saveToCatalog && !isAdminAuthorized(req)) {
      return res.status(401).json({ error: '保存到目录需要管理员口令' })
    }

    const plainWords = (Array.isArray(rawWords) ? rawWords : [])
      .map((item) => (typeof item === 'string' ? item : item && item.word))
      .filter(Boolean)

    const normalized = attachPinyin(plainWords).slice(0, 30)
    if (normalized.length === 0) {
      return res.status(400).json({ error: '请至少保留 1 个有效中文词语' })
    }

    const now = new Date()
    const defaultTitle = `拍照听写（${now.getMonth() + 1}月${now.getDate()}日）`
    const finalTitle = String(title || '').trim() || defaultTitle
    const baseUrl = getBaseUrl(req)
    const lessonId = `zh-custom-${Date.now()}`

    const wordEntries = []

    if (saveToCatalog) {
      // 保存到语文目录：使用标准课时音频路径，方便目录复用与 /admin 试听
      for (let i = 0; i < normalized.length; i++) {
        const item = normalized[i]
        const rel = getChineseWordAudioRel(lessonId, i)
        await generateOneClip({ text: item.word, lang: 'zh', relNoExt: rel })
        const audioRel = resolveChineseWordAudioUrl(lessonId, i)
        wordEntries.push({
          word: item.word,
          pinyin: item.pinyin,
          wordAudioUrl: audioRel ? `${baseUrl}${audioRel}` : '',
          contextAudioUrl: ''
        })
      }

      const chineseData = readJson('chinese.json')
      chineseData.lessons.unshift({
        id: lessonId,
        unitNo: 0,
        unitTitle: '自定义 · 拍照听写',
        lessonNo: '拍照听写',
        title: finalTitle,
        shortTitle: finalTitle,
        groupLabel: '',
        enabled: true,
        isCustom: true,
        words: normalized.map((w) => ({ word: w.word, pinyin: w.pinyin }))
      })
      writeJson('chinese.json', chineseData)
    } else {
      // 仅本次临时听写：按词语内容哈希缓存音频，避免重复合成
      for (const item of normalized) {
        const hashKey = crypto.createHash('md5').update(item.word).digest('hex').slice(0, 12)
        const rel = getCustomChineseWordAudioRel(hashKey)
        await generateOneClip({ text: item.word, lang: 'zh', relNoExt: rel })
        const audioRel = resolveCustomChineseWordAudioUrl(hashKey)
        wordEntries.push({
          word: item.word,
          pinyin: item.pinyin,
          wordAudioUrl: audioRel ? `${baseUrl}${audioRel}` : '',
          contextAudioUrl: ''
        })
      }
    }

    const orderedWords = shuffle ? shuffleArray(wordEntries) : wordEntries

    res.json({
      ok: true,
      lesson: {
        id: lessonId,
        title: finalTitle,
        shortTitle: finalTitle,
        isCustom: true,
        savedToCatalog: Boolean(saveToCatalog),
        shuffled: Boolean(shuffle),
        wordCount: orderedWords.length,
        words: orderedWords
      }
    })
  } catch (err) {
    console.error('[CUSTOM DICTATION ERROR]', err)
    res.status(500).json({ error: err.message || '语音生成失败，请重试' })
  }
})

app.get('/api/math/:id', (req, res) => {
  const data = readJson('math.json')
  const topic = data.topics.find((t) => t.id === req.params.id)
  if (!topic) return res.status(404).json({ error: '未找到该数学专项' })
  const questions = generateMathQuestions(topic)
  res.json({
    id: topic.id,
    unitNo: topic.unitNo,
    unitTitle: topic.unitTitle,
    title: topic.title,
    desc: topic.desc,
    count: questions.length,
    questions
  })
})

app.get('/api/english/:id', (req, res) => {
  const data = readJson('english.json')
  const unit = data.units.find((u) => u.id === req.params.id)
  if (!unit) return res.status(404).json({ error: '未找到该英语单元' })
  res.json(enrichEnglishUnit(unit, getBaseUrl(req)))
})

// ==========================================
// 2. 家长本地课时开关与音频试听管理接口（/admin）
// ==========================================

// 公网部署时务必设置 ADMIN_TOKEN，否则任何人都能开关课时、触发音频生成。
app.use(['/admin', '/api/admin'], requireAdmin)

app.get('/admin', (_req, res) => {
  res.sendFile(path.join(ROOT_DIR, 'public', 'admin.html'))
})

app.get('/api/admin/overview', (req, res) => {
  const baseUrl = getBaseUrl(req)
  const meta = readJson('meta.json')
  const chinese = readJson('chinese.json')
  const math = readJson('math.json')
  const english = readJson('english.json')

  res.json({
    meta,
    chinese: {
      version: chinese.version,
      lessons: chinese.lessons.map((l) => enrichChineseLesson(l, baseUrl))
    },
    math: {
      version: math.version,
      topics: math.topics.map((t) => ({
        ...t,
        validPoolCount: countValidQuestions(t)
      }))
    },
    english: {
      version: english.version,
      units: english.units.map((u) => enrichEnglishUnit(u, baseUrl))
    }
  })
})

app.patch('/api/admin/toggle', (req, res) => {
  const { subject, id, enabled } = req.body || {}
  if (!['chinese', 'math', 'english'].includes(subject) || !id || typeof enabled !== 'boolean') {
    return res.status(400).json({ error: '参数不合法' })
  }

  const fileMap = { chinese: 'chinese.json', math: 'math.json', english: 'english.json' }
  const listKeyMap = { chinese: 'lessons', math: 'topics', english: 'units' }
  const filename = fileMap[subject]
  const listKey = listKeyMap[subject]

  const data = readJson(filename)
  const item = data[listKey].find((x) => x.id === id)
  if (!item) return res.status(404).json({ error: '未找到对应条目' })

  item.enabled = enabled
  writeJson(filename, data)
  res.json({ ok: true, id, enabled })
})

app.post('/api/admin/gen-audio', async (req, res) => {
  try {
    const { targetId = '', all = false, force = false } = req.body || {}
    const summary = await collectAndGenerate({ all, targetId, force })
    res.json({ ok: true, summary })
  } catch (err) {
    res.status(500).json({ error: err.message || '音频生成失败' })
  }
})

app.get('/api/admin/math-preview/:id', (req, res) => {
  const data = readJson('math.json')
  const topic = data.topics.find((t) => t.id === req.params.id)
  if (!topic) return res.status(404).json({ error: '未找到该数学专项' })
  res.json({
    title: topic.title,
    questions: generateMathQuestions(topic)
  })
})

app.listen(PORT, HOST, () => {
  console.log(`星芽同步练后端已启动：http://${HOST}:${PORT}`)
  console.log(`家长课时切换与试听台：http://${HOST}:${PORT}/admin`)
})
