'use strict';
/**
 * 示例题库：让新装的系统一打开就有题可练（可在题库里直接删）。
 * 题目内容在 seed/questions.json，结构与「新增题目」接口一致。
 */
const fs = require('fs');
const path = require('path');
const { normalizeQuestion } = require('./questions');

const SAMPLES = JSON.parse(fs.readFileSync(path.join(__dirname, 'seed', 'questions.json'), 'utf8'));
const CATEGORY = '示例题库';
const INS = `INSERT INTO questions(type, category_id, stem, options, answer, analysis, material, sub_questions, subjective,
    score, time_limit, buzzer_window, answer_time, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;

function ensureCategory(db) {
  const row = db.prepare('SELECT id FROM categories WHERE name = ?').get(CATEGORY);
  if (row) return row.id;
  return Number(db.prepare('INSERT INTO categories(name, sort) VALUES (?, 999)').run(CATEGORY).lastInsertRowid);
}

/** 写入示例题：题干已存在则跳过，可重复执行 */
function seedQuestions(db) {
  const catId = ensureCategory(db);
  const exists = db.prepare('SELECT id FROM questions WHERE stem = ?');
  const ins = db.prepare(INS);
  let inserted = 0, skipped = 0;
  const t = Date.now();
  db.transaction(() => {
    for (const raw of SAMPLES) {
      if (exists.get(raw.stem)) { skipped++; continue; }
      const q = normalizeQuestion(Object.assign({}, raw, { categoryId: catId }));
      ins.run(q.type, q.category_id, q.stem, q.options, q.answer, q.analysis, q.material, q.sub_questions, q.subjective,
        q.score, q.time_limit, q.buzzer_window, q.answer_time, t, t);
      inserted++;
    }
  })();
  return { inserted, skipped, total: SAMPLES.length, category: CATEGORY };
}

/** 全新安装时（题库为空）自动放一份示例题；SEED_ON_EMPTY=1 时才启用（打包给别人的版本会开） */
function seedIfEmpty(db) {
  if (String(process.env.SEED_ON_EMPTY) !== '1') return null;
  const n = db.prepare('SELECT COUNT(*) AS n FROM questions').get().n;
  if (n) return null;
  const r = seedQuestions(db);
  console.log('[init] 已预置 ' + r.inserted + ' 道示例题（分类：' + r.category + '，可在题库中删除）');
  return r;
}

module.exports = { seedQuestions, seedIfEmpty, SAMPLES, CATEGORY };
