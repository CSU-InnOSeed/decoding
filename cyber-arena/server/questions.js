'use strict';
const { bad, str, clamp } = require('./util');

const TYPES = ['required', 'buzzer', 'scenario'];
const arr = v => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]);

/** 把选项答案规整成去重升序的索引数组，并校验范围。 */
function normAnswer(raw, optionCount, where) {
  const list = arr(raw).map(Number).filter(n => Number.isInteger(n));
  if (!list.length) throw bad(where + '没有设置正确答案');
  if (list.some(n => n < 0 || n >= optionCount)) throw bad(where + '的正确答案超出选项范围');
  return [...new Set(list)].sort();
}
function normOptions(raw, where) {
  const opts = arr(raw).map(o => str(o, 300));
  if (opts.length < 2 || opts.length > 8) throw bad(where + '需要 2–8 个选项');
  if (opts.some(o => !o)) throw bad(where + '有空白选项');
  return opts;
}

/**
 * 校验并规整题目数据。后台保存和比赛编排都走这里，保证进库的题目一定是合法的。
 * 返回可直接入库的扁平对象（JSON 字段为字符串）。
 */
function normalizeQuestion(input, old) {
  const q = Object.assign({}, old || {}, input || {});
  const type = str(q.type, 20);
  if (!TYPES.includes(type)) throw bad('题型不合法');
  const stem = str(q.stem, 1000);
  if (!stem) throw bad('题干不能为空');

  const out = {
    type, category_id: q.categoryId != null && q.categoryId !== '' ? Number(q.categoryId) : null,
    stem, analysis: str(q.analysis, 2000), material: '', options: null, answer: null, sub_questions: null, subjective: null,
    score: clamp(Math.round(Number(q.score) || 100), 1, 1000),
    time_limit: clamp(Math.round(Number(q.time_limit) || (type === 'scenario' ? 180 : type === 'buzzer' ? 15 : 20)), 5, 900),
    buzzer_window: clamp(Math.round(Number(q.buzzer_window) || 10), 3, 60),
    answer_time: clamp(Math.round(Number(q.answer_time) || 15), 5, 120)
  };
  if (type === 'scenario') {
    const subs = arr(q.subQuestions);
    if (!subs.length || subs.length > 8) throw bad('情景题需要 1–8 个连环小问');
    out.material = str(q.material, 5000);
    out.sub_questions = JSON.stringify(subs.map((s, i) => {
      const w = '第 ' + (i + 1) + ' 个小问';
      const options = normOptions(s && s.options, w);
      const stem = str(s && s.stem, 500);
      if (!stem) throw bad(w + '题干不能为空');
      return { stem, options, answer: normAnswer(s && s.answer, options.length, w) };
    }));
    const sj = q.subjective;
    if (sj && str(sj.stem, 500)) {
      out.subjective = JSON.stringify({ stem: str(sj.stem, 500), full: clamp(Math.round(Number(sj.full) || 30), 1, 500), rubric: str(sj.rubric, 1000) });
    }
    // 情景题的 score 表示每道客观小问的分值
    out.options = null; out.answer = null;
  } else {
    const options = normOptions(q.options, '题目');
    out.options = JSON.stringify(options);
    out.answer = JSON.stringify(normAnswer(q.answer, options.length, '题目'));
  }
  return out;
}

/** 给前端用的完整题目对象。 */
function viewQuestion(row) {
  if (!row) return null;
  const P = v => (v == null ? null : JSON.parse(v));
  return {
    id: row.id, type: row.type, categoryId: row.category_id, stem: row.stem, analysis: row.analysis || '',
    material: row.material || '', options: row.options ? P(row.options) : null, answer: row.answer ? P(row.answer) : null,
    subQuestions: row.sub_questions ? P(row.sub_questions) : null,
    subjective: row.subjective ? P(row.subjective) : null,
    score: row.score, timeLimit: row.time_limit, buzzerWindow: row.buzzer_window, answerTime: row.answer_time,
    createdAt: row.created_at, updatedAt: row.updated_at
  };
}

/** 比赛中下发给客户端的题面，不含答案。 */
function publicQuestion(row) {
  const v = viewQuestion(row);
  if (!v) return null;
  return {
    id: v.id, type: v.type, stem: v.stem, options: v.options, material: v.material,
    // multi 只说明“是否多选”，不泄露具体答案；客户端据此决定单选/多选交互
    multi: v.type !== 'scenario' && v.answer.length > 1,
    subQuestions: v.subQuestions ? v.subQuestions.map(s => ({ stem: s.stem, options: s.options, multi: s.answer.length > 1 })) : null,
    subjective: v.subjective ? { stem: v.subjective.stem, full: v.subjective.full } : null
  };
}

module.exports = { TYPES, normalizeQuestion, viewQuestion, publicQuestion };
