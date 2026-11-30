'use strict';
const HEADERS = ['题型', '分类', '题干', '选项A', '选项B', '选项C', '选项D', '选项E', '选项F', '正确答案', '分值', '限时(秒)', '抢答窗口(秒)', '作答限时(秒)', '解析'];
const LETTERS = [...'ABCDEFGH'];
const router = require('express').Router();
const XLSX = require('xlsx');
const { db, audit } = require('../db');
const A = require('../auth');
const { normalizeQuestion, viewQuestion } = require('../questions');
const { bad, wrap, str, rid, now } = require('../util');

router.use(A.authRequired, A.roleRequired('owner', 'host'));

// ---------- 分类 ----------
router.get('/categories', wrap(async (req, res) => {
  const rows = db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM questions q WHERE q.category_id = c.id) AS count
                           FROM categories c ORDER BY c.sort, c.id`).all();
  res.json({ code: 0, data: rows });
}));
router.post('/categories', wrap(async (req, res) => {
  const name = str((req.body || {}).name, 30);
  if (!name) throw bad('分类名不能为空');
  if (db.prepare('SELECT id FROM categories WHERE name = ?').get(name)) throw bad('分类已存在');
  const info = db.prepare('INSERT INTO categories(name, sort) VALUES (?, (SELECT COUNT(*) FROM categories))').run(name);
  res.json({ code: 0, data: db.prepare('SELECT * FROM categories WHERE id = ?').get(info.lastInsertRowid) });
}));
router.put('/categories/:id', wrap(async (req, res) => {
  const name = str((req.body || {}).name, 30);
  if (!name) throw bad('分类名不能为空');
  db.prepare('UPDATE categories SET name = ? WHERE id = ?').run(name, req.params.id);
  res.json({ code: 0, data: { ok: true } });
}));
router.delete('/categories/:id', wrap(async (req, res) => {
  const used = db.prepare('SELECT COUNT(*) AS n FROM questions WHERE category_id = ?').get(req.params.id).n;
  if (used) throw bad('该分类下还有 ' + used + ' 道题，不能删除');
  db.prepare('DELETE FROM categories WHERE id = ?').run(req.params.id);
  res.json({ code: 0, data: { ok: true } });
}));

// ---------- 题目 ----------
router.get('/', wrap(async (req, res) => {
  const { type = '', categoryId = '', keyword = '' } = req.query;
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const size = Math.min(100, parseInt(req.query.size) || 20);
  const where = [];
  const args = [];
  if (type) { where.push('q.type = ?'); args.push(type); }
  if (categoryId) { where.push('q.category_id = ?'); args.push(Number(categoryId)); }
  if (keyword) { where.push('q.stem LIKE ?'); args.push('%' + keyword + '%'); }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  const total = db.prepare('SELECT COUNT(*) AS n FROM questions q ' + w).get(...args).n;
  const rows = db.prepare(`SELECT q.*, c.name AS category_name FROM questions q LEFT JOIN categories c ON c.id = q.category_id
                           ${w} ORDER BY q.id DESC LIMIT ? OFFSET ?`).all(...args, size, (page - 1) * size);
  res.json({ code: 0, data: { total, page, size, list: rows.map(viewQuestion) } });
}));

// 一键放入示例题库（已存在的题干会跳过，可重复点）
router.post('/seed', wrap(async (req, res) => {
  const { seedQuestions } = require('../seed');
  const r = seedQuestions(db);
  audit(req.user.id, null, 'question.seed', { inserted: r.inserted, skipped: r.skipped });
  res.json({ code: 0, data: r });
}));

router.get('/all', wrap(async (req, res) => {
  // 供比赛编排选用：只带列表所需字段
  const rows = db.prepare(`SELECT q.id, q.type, q.stem, q.score, q.time_limit, q.buzzer_window, q.answer_time, q.category_id, c.name AS category_name
                           FROM questions q LEFT JOIN categories c ON c.id = q.category_id ORDER BY q.id DESC`).all();
  res.json({ code: 0, data: rows.map(r => ({ id: r.id, type: r.type, stem: r.stem.slice(0, 60), score: r.score, timeLimit: r.time_limit, buzzerWindow: r.buzzer_window, answerTime: r.answer_time, categoryId: r.category_id, categoryName: r.category_name })) });
}));

router.get('/template', (req, res) => {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([HEADERS]);
  ws['!cols'] = HEADERS.map(h => ({ wch: h === '题干' || h === '解析' ? 40 : 14 }));
  XLSX.utils.book_append_sheet(wb, ws, '题目');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    ['填写说明'], ['题型'], ['  必答题：所有人作答，答对得分，答错不扣分'], ['  抢答题：先抢先答，答错扣分'],
    ['分类'], ['  填已有分类名；不存在会自动新建'], ['正确答案'], ['  填选项字母，多个正确答案连写，如 AC'], ['情景挑战题'], ['  结构复杂，请在网页后台手动创建，不支持 Excel 导入']
  ]), '填写说明');
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="question-template.xlsx"');
  res.send(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
});

router.get('/:id', wrap(async (req, res) => {
  const row = db.prepare('SELECT * FROM questions WHERE id = ?').get(req.params.id);
  if (!row) throw bad('题目不存在');   // 之前返回 200 + null，前端会把 null 当成“新题目”，容易出怪问题
  res.json({ code: 0, data: viewQuestion(row) });
}));

router.post('/', wrap(async (req, res) => {
  const q = normalizeQuestion(req.body);
  const t = now();
  const info = db.prepare(`INSERT INTO questions(type, category_id, stem, options, answer, analysis, material, sub_questions, subjective,
        score, time_limit, buzzer_window, answer_time, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(q.type, q.category_id, q.stem, q.options, q.answer, q.analysis, q.material, q.sub_questions, q.subjective,
      q.score, q.time_limit, q.buzzer_window, q.answer_time, t, t);
  audit(req.user.id, null, 'question.create', { id: info.lastInsertRowid, type: q.type });
  res.json({ code: 0, data: viewQuestion(db.prepare('SELECT * FROM questions WHERE id = ?').get(info.lastInsertRowid)) });
}));

router.put('/:id', wrap(async (req, res) => {
  const row = db.prepare('SELECT * FROM questions WHERE id = ?').get(req.params.id);
  if (!row) throw bad('题目不存在');
  const old = viewQuestion(row);
  const q = normalizeQuestion(req.body, {
    type: old.type, stem: old.stem, options: old.options, answer: old.answer, analysis: old.analysis, material: old.material,
    subQuestions: old.subQuestions, subjective: old.subjective, score: old.score, timeLimit: old.timeLimit,
    buzzerWindow: old.buzzerWindow, answerTime: old.answerTime, categoryId: old.categoryId
  });
  db.prepare(`UPDATE questions SET type=?, category_id=?, stem=?, options=?, answer=?, analysis=?, material=?, sub_questions=?, subjective=?,
              score=?, time_limit=?, buzzer_window=?, answer_time=?, updated_at=? WHERE id=?`)
    .run(q.type, q.category_id, q.stem, q.options, q.answer, q.analysis, q.material, q.sub_questions, q.subjective,
      q.score, q.time_limit, q.buzzer_window, q.answer_time, now(), row.id);
  audit(req.user.id, null, 'question.update', { id: row.id });
  res.json({ code: 0, data: viewQuestion(db.prepare('SELECT * FROM questions WHERE id = ?').get(row.id)) });
}));

router.delete('/:id', wrap(async (req, res) => {
  const used = db.prepare("SELECT COUNT(*) AS n FROM match_rounds r JOIN matches m ON m.id = r.match_id WHERE r.question_id = ? AND m.status != 'draft'").get(req.params.id).n;
  if (used) throw bad('该题已被 ' + used + ' 场已开始的比赛使用，不能删除');
  db.prepare('DELETE FROM questions WHERE id = ?').run(req.params.id);
  db.prepare('DELETE FROM match_rounds WHERE question_id = ?').run(req.params.id);
  audit(req.user.id, null, 'question.delete', { id: req.params.id });
  res.json({ code: 0, data: { ok: true } });
}));

// ---------- Excel 导入 ----------

// 解析结果暂存，确认后才写库
const importCache = new Map();

/** 解析上传的 Excel，逐行校验，结果暂存并返回预览，不写库。 */
router.post('/import', wrap(async (req, res) => {
  const b64 = String((req.body || {}).data || '');
  if (!b64) throw bad('没有收到文件');
  const buf = Buffer.from(b64, 'base64');
  if (buf.length > 8 * 1024 * 1024) throw bad('文件不能超过 8MB');
  let wb;
  try { wb = XLSX.read(buf, { type: 'buffer' }); } catch (e) { throw bad('无法解析该文件，请使用 .xlsx 格式的模板'); }
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { defval: '' });
  if (!rows.length) throw bad('表格里没有数据');
  if (rows.length > 2000) throw bad('单次最多导入 2000 题');
  const cats = new Map(db.prepare('SELECT id, name FROM categories').all().map(c => [c.name, c.id]));
  const ok = [], errors = [];
  rows.forEach((r, i) => {
    const n = i + 2;
    const g = k => String(r[k] == null ? '' : r[k]).trim();
    const type = g('题型').replace(/\s/g, '');
    const t = type === '必答题' ? 'required' : type === '抢答题' ? 'buzzer' : null;
    if (!t) return errors.push({ row: n, message: type === '情景挑战题' || type === '情景题' ? '情景挑战题请在网页后台手动创建' : '题型只能填“必答题”或“抢答题”' });
    const options = LETTERS.map(L => g('选项' + L)).filter(Boolean);
    const ans = g('正确答案').toUpperCase().split('').map(ch => LETTERS.indexOf(ch)).filter(x => x >= 0);
    try {
      const q = normalizeQuestion({ type: t, stem: g('题干'), options, answer: ans, analysis: g('解析'),
        score: Number(g('分值')) || undefined, timeLimit: Number(g('限时(秒)')) || undefined,
        buzzerWindow: Number(g('抢答窗口(秒)')) || undefined, answerTime: Number(g('作答限时(秒)')) || undefined });
      const cat = g('分类');
      ok.push({ q, categoryName: cat, row: n, summary: q.stem.slice(0, 30) });
    } catch (e) { errors.push({ row: n, message: e.message }); }
  });
  const token = rid(16);
  importCache.set(token, { items: ok, user: req.user.id, cats: [...new Set(ok.map(x => x.categoryName).filter(Boolean))] });
  setTimeout(() => importCache.delete(token), 15 * 60 * 1000).unref();
  res.json({ code: 0, data: { token, total: rows.length, okCount: ok.length, errors, preview: ok.slice(0, 20).map(x => ({ row: x.row, summary: x.summary, type: x.q.type })) } });
}));

router.post('/import/:token/commit', wrap(async (req, res) => {
  const cache = importCache.get(req.params.token);
  if (!cache) throw bad('预览已过期，请重新上传');
  const created = db.transaction(() => {
    const newCats = cache.cats.filter(n => !db.prepare('SELECT id FROM categories WHERE name = ?').get(n)).map(n => {
      const info = db.prepare('INSERT INTO categories(name, sort) VALUES (?, (SELECT COUNT(*) FROM categories))').run(n);
      return [n, Number(info.lastInsertRowid)];
    });
    const catId = new Map(newCats);
    const t = now();
    const ins = db.prepare(`INSERT INTO questions(type, category_id, stem, options, answer, analysis, material, sub_questions, subjective,
        score, time_limit, buzzer_window, answer_time, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const it of cache.items) {
      const q = it.q;
      ins.run(q.type, it.categoryName ? (catId.get(it.categoryName) || db.prepare('SELECT id FROM categories WHERE name = ?').get(it.categoryName).id) : null,
        q.stem, q.options, q.answer, q.analysis, q.material, q.sub_questions, q.subjective, q.score, q.time_limit, q.buzzer_window, q.answer_time, t, t);
    }
    return cache.items.length;
  })();
  importCache.delete(req.params.token);
  audit(req.user.id, null, 'question.import', { count: created });
  res.json({ code: 0, data: { imported: created } });
}));

module.exports = router;
