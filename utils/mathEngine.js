/**
 * 数学同步口算规则引擎（严格遵循 MVP v1.1 PRD §4.1）
 * - 每组目标 10 题，按已复核的当前专项规则生成；单轮不重复
 * - 加法和乘法交换两个操作数视为同一道题，减法和除法不交换
 * - 只生成结果为单个非负整数的口算题，不出现余数、分数、小数或负数
 * - 有效题少于目标题数时按实际数量出题，绝不跨专项凑数
 */

function randInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min
}

function dedupeKey(a, op, b) {
  if (op === '+' || op === '×') {
    return `${Math.min(a, b)}${op}${Math.max(a, b)}`
  }
  return `${a}${op}${b}`
}

function buildCandidatePool(rule) {
  const pool = []
  const seen = new Set()

  const add = (a, op, b, answer) => {
    if (!Number.isInteger(answer) || answer < 0) return
    const key = dedupeKey(a, op, b)
    if (seen.has(key)) return
    seen.add(key)
    pool.push({
      a,
      op,
      b,
      answer,
      expression: `${a} ${op} ${b}`
    })
  }

  switch (rule.type) {
    case 'mul_range': {
      for (let a = rule.aMin; a <= rule.aMax; a++) {
        for (let b = rule.bMin; b <= rule.bMax; b++) {
          add(a, '×', b, a * b)
        }
      }
      break
    }
    case 'mul_tens_tens': {
      for (let a = rule.aTenMin; a <= rule.aTenMax; a++) {
        for (let b = rule.bTenMin; b <= rule.bTenMax; b++) {
          add(a * 10, '×', b * 10, a * b * 100)
        }
      }
      break
    }
    case 'mul_tens_2d': {
      for (let t = rule.tenMin; t <= rule.tenMax; t++) {
        for (let b = rule.bMin; b <= rule.bMax; b++) {
          add(t * 10, '×', b, t * 10 * b)
        }
      }
      break
    }
    case 'div_exact': {
      for (let d = rule.divisorMin; d <= rule.divisorMax; d++) {
        for (let q = rule.quotientMin; q <= rule.quotientMax; q++) {
          add(d * q, '÷', d, q)
        }
      }
      break
    }
    case 'div_exact_tens': {
      for (let d = rule.divisorMin; d <= rule.divisorMax; d++) {
        for (let qt = rule.quotientTenMin; qt <= rule.quotientTenMax; qt++) {
          const q = qt * 10
          add(d * q, '÷', d, q)
        }
      }
      break
    }
    case 'div_exact_2d': {
      const maxDividend = rule.maxDividend || 99
      for (let d = rule.divisorMin; d <= rule.divisorMax; d++) {
        for (let q = rule.quotientMin; q <= rule.quotientMax; q++) {
          const dividend = d * q
          if (dividend >= 10 && dividend <= maxDividend) {
            add(dividend, '÷', d, q)
          }
        }
      }
      break
    }
    case 'add_tens': {
      const maxRes = rule.maxResult || 1000
      for (let a = rule.aTenMin; a <= rule.aTenMax; a++) {
        for (let b = rule.bTenMin; b <= rule.bTenMax; b++) {
          const ans = (a + b) * 10
          if (ans <= maxRes) {
            add(a * 10, '+', b * 10, ans)
          }
        }
      }
      break
    }
    case 'sub_tens': {
      for (let a = rule.aTenMin; a <= rule.aTenMax; a++) {
        for (let b = rule.bTenMin; b <= rule.bTenMax; b++) {
          if (a > b) {
            add(a * 10, '-', b * 10, (a - b) * 10)
          }
        }
      }
      break
    }
    default:
      break
  }

  return pool
}

export function countValidQuestions(topic) {
  if (!topic || !topic.rule) return 0
  return buildCandidatePool(topic.rule).length
}

export function generateMathQuestions(topic) {
  if (!topic || !topic.rule) return []
  const pool = buildCandidatePool(topic.rule)
  const target = Math.min(topic.count || 10, pool.length)

  // Fisher-Yates 洗牌后取前 target 道
  for (let i = pool.length - 1; i > 0; i--) {
    const j = randInt(0, i)
    ;[pool[i], pool[j]] = [pool[j], pool[i]]
  }

  return pool.slice(0, target).map((q, idx) => ({
    ...q,
    index: idx + 1
  }))
}
