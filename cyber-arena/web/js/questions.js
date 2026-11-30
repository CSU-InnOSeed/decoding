import { api, guard } from './lib/api.js';
import { $, el, esc, toast, topbar, modal, confirmDlg, typeTag, LETTERS, fileToB64 } from './lib/ui.js';

const me = await guard(['host', 'owner']);
if (!me) await new Promise(() => {});   // 未登录或角色不符：页面正在跳转，停在这里不再往下执行（不产生报错）
topbar('questions.html');

let cats = [], curCat = '', page = 1, total = 0;

// ---------- 分类 ----------
async function loadCats() { cats = await api.get('/api/questions/categories'); renderCats(); }
function renderCats() {
  const box = $('#cats'); box.innerHTML = '';
  const all = el('div', { class: 'catItem' + (curCat === '' ? ' on' : ''), onclick: () => { curCat = ''; page = 1; renderCats(); load(); } }, el('span', { class: 'n' }, '全部分类'), el('span', { class: 'c' }, cats.reduce((s, c) => s + c.count, 0)));
  box.appendChild(all);
  cats.forEach(c => box.appendChild(el('div', { class: 'catItem' + (String(curCat) === String(c.id) ? ' on' : ''), onclick: () => { curCat = c.id; page = 1; renderCats(); load(); } },
    el('span', { class: 'n' }, esc(c.name)), el('span', { class: 'c' }, c.count),
    el('span', { class: 'x', title: '删除分类', onclick: e => { e.stopPropagation(); delCat(c); } }, '×'))));
}
$('#catForm').onsubmit = async e => {
  e.preventDefault();
  const name = e.target.name.value.trim();
  try { await api.post('/api/questions/categories', { name }); e.target.reset(); await loadCats(); toast('分类已添加', 'ok'); } catch (err) { toast(err.message, 'err'); }
};
async function delCat(c) {
  if (!await confirmDlg('删除分类「' + c.name + '」？')) return;
  try { await api.del('/api/questions/categories/' + c.id); if (String(curCat) === String(c.id)) curCat = ''; await loadCats(); load(); } catch (err) { toast(err.message, 'err'); }
}

// ---------- 列表 ----------
async function load() {
  const p = new URLSearchParams({ page, size: 20 });
  const t = $('#fType').value, k = $('#fKey').value.trim();
  if (t) p.set('type', t); if (curCat !== '') p.set('categoryId', curCat); if (k) p.set('keyword', k);
  try {
    const d = await api.get('/api/questions?' + p);
    total = d.total;
    const box = $('#list'); box.innerHTML = '';
    if (!d.list.length) return box.appendChild(el('tr', {}, el('td', { colspan: 8, class: 'empty' }, el('b', {}, '没有题目'), '点击右上角新增题目，或用 Excel 批量导入')));
    d.list.forEach(q => box.appendChild(el('tr', {},
      el('td', { class: 'muted' }, q.id), el('td', {}, typeTag(q.type)),
      el('td', {}, esc((cats.find(c => c.id === q.categoryId) || {}).name || '—')),
      el('td', { class: 'stemCell', title: q.stem }, esc(q.stem)),
      el('td', { class: 'mono' }, q.type === 'scenario' ? el('span', { class: 'muted' }, q.subQuestions.length + ' 小问' + (q.subjective ? ' + 主观' : '')) : q.answer.map(i => LETTERS[i]).join('')),
      el('td', { class: 'num' }, q.score), el('td', { class: 'num muted' }, q.timeLimit + 's'),
      el('td', { class: 'ops', style: { textAlign: 'right' } }, el('button', { class: 'btn sm', onclick: () => openEditor(q) }, '编辑'), ' ', el('button', { class: 'btn sm danger', onclick: () => delQ(q) }, '删除')))));
    renderPager();
  } catch (err) { toast(err.message, 'err'); }
}
function renderPager() {
  const pages = Math.max(1, Math.ceil(total / 20));
  const box = $('#pager'); box.innerHTML = '';
  box.append(el('span', {}, '共 ' + total + ' 题'), el('button', { class: 'btn sm', disabled: page <= 1, onclick: () => { page--; load(); } }, '上一页'),
    el('span', { class: 'mono' }, page + ' / ' + pages), el('button', { class: 'btn sm', disabled: page >= pages, onclick: () => { page++; load(); } }, '下一页'));
}
$('#fBtn').onclick = () => { page = 1; load(); };
$('#fKey').onkeydown = e => { if (e.key === 'Enter') { page = 1; load(); } };
$('#fType').onchange = () => { page = 1; load(); };

async function delQ(q) {
  if (!await confirmDlg('删除这道题？', '删除')) return;
  try { await api.del('/api/questions/' + q.id); toast('已删除', 'ok'); loadCats(); load(); } catch (err) { toast(err.message, 'err'); }
}

// ---------- 题目编辑器 ----------
/** 选项编辑器：initial = [{text, ok}]；返回节点，node._get() 取 { options, answer } */
function optionsEditor(initial) {
  const data = (initial && initial.length ? initial : [{}, {}]).map(o => ({ text: o.text || '', ok: !!o.ok }));
  const node = el('div', {});
  const redraw = () => {
    node.innerHTML = '';
    data.forEach((o, i) => {
      const inp = el('input', { class: 'inp sm', value: o.text, maxlength: 300, placeholder: '选项 ' + LETTERS[i] + ' 内容' });
      inp.oninput = () => { o.text = inp.value; };
      const mk = el('button', { type: 'button', class: 'mark' + (o.ok ? ' on' : ''), title: '标记为正确答案' }, '✓');
      mk.onclick = () => { o.ok = !o.ok; mk.classList.toggle('on', o.ok); };
      node.appendChild(el('div', { class: 'optRow' }, el('span', { class: 'k' }, LETTERS[i]), inp, mk,
        el('button', { type: 'button', class: 'btn sm ghost', disabled: data.length <= 2, onclick: () => { data.splice(i, 1); redraw(); } }, '×')));
    });
    if (data.length < 8) node.appendChild(el('button', { type: 'button', class: 'btn sm', onclick: () => { data.push({ text: '', ok: false }); redraw(); } }, '+ 添加选项'));
  };
  redraw();
  node._get = () => ({ options: data.map(o => o.text.trim()), answer: data.map((o, i) => o.ok ? i : -1).filter(i => i >= 0) });
  return node;
}

function openEditor(q) {
  const isNew = !q;
  q = q || { type: 'required', categoryId: curCat === '' ? null : Number(curCat), stem: '', options: ['', ''], answer: [], analysis: '', score: 100, timeLimit: 20, buzzerWindow: 10, answerTime: 15, material: '', subQuestions: [], subjective: null };
  const typeSel = el('select', { class: 'inp', name: 'type' }, [['required', '必答题'], ['buzzer', '抢答题'], ['scenario', '情景挑战题']].map(([v, t]) => el('option', { value: v }, t)));
  typeSel.value = q.type;
  const catSel = el('select', { class: 'inp', name: 'categoryId' }, el('option', { value: '' }, '（不分类）'), cats.map(c => el('option', { value: c.id }, c.name)));
  catSel.value = q.categoryId == null ? '' : q.categoryId;
  const num = (name, label, val, min, max) => el('div', { class: 'fld' }, el('label', {}, label), el('input', { class: 'inp', type: 'number', name, value: val, min, max, step: 1 }));

  const body = el('form', { id: 'qForm', onsubmit: e => e.preventDefault() });
  const common = el('div', { class: 'form-grid' }, el('div', { class: 'fld' }, el('label', {}, '题型'), typeSel), el('div', { class: 'fld' }, el('label', {}, '分类'), catSel));
  const dyn = el('div', {});
  body.append(common, dyn);
  let optNode, subNodes = [];

  const draw = () => {
    dyn.innerHTML = ''; subNodes = [];
    const t = typeSel.value;
    if (t !== 'scenario') {
      const stem = el('textarea', { class: 'inp', name: 'stem', required: true, maxlength: 1000, placeholder: '题干内容' }); stem.value = q.stem;
      optNode = optionsEditor(q.options.map((text, i) => ({ text, ok: q.answer.includes(i) })));
      const analysis = el('textarea', { class: 'inp', name: 'analysis', maxlength: 2000, style: { minHeight: '60px' }, placeholder: '答案解析（可选，揭晓时向同学展示）' }); analysis.value = q.analysis || '';
      dyn.append(el('div', { class: 'fld' }, el('label', {}, '题干', el('i', { class: 'no' }, '*')), stem),
        el('div', { class: 'fld' }, el('label', {}, '选项（点击 ✓ 标记正确答案，可标记多个为多选题）'), optNode),
        el('div', { class: 'form-grid' }, num('score', '分值', q.score, 1, 1000), num('timeLimit', '作答限时（秒）', q.timeLimit, 5, 900),
          t === 'buzzer' ? num('buzzerWindow', '抢答窗口（秒）', q.buzzerWindow, 3, 60) : null, t === 'buzzer' ? num('answerTime', '抢到后作答限时（秒）', q.answerTime, 5, 120) : null),
        el('div', { class: 'fld' }, el('label', {}, '解析'), analysis));
    } else {
      const stem = el('input', { class: 'inp', name: 'stem', required: true, maxlength: 300, placeholder: '情景标题，例如：一次钓鱼邮件引发的应急响应' }); stem.value = q.stem;
      const material = el('textarea', { class: 'inp', name: 'material', required: true, maxlength: 5000, style: { minHeight: '140px' }, placeholder: '情景材料：描述事件背景、给出一段日志 / 聊天记录 / 代码 / 网络流量等，同学需要据此连环回答后续小问' }); material.value = q.material || '';
      const subsBox = el('div', {});
      if (!q.subQuestions.length) q.subQuestions.push({ stem: '', options: ['', ''], answer: [] });   // 新建情景题默认带 1 个小问
      const drawSubs = () => {
        subsBox.innerHTML = ''; subNodes = [];
        (q.subQuestions || []).forEach((sq, i) => {
          const st = el('input', { class: 'inp', required: true, maxlength: 500, placeholder: '第 ' + (i + 1) + ' 小问题干', value: sq.stem });
          const oe = optionsEditor(sq.options.map((text, j) => ({ text, ok: sq.answer.includes(j) })));
          subNodes.push({ st, oe });
          subsBox.appendChild(el('div', { class: 'subQ' }, el('h4', {}, el('span', {}, '小问 ' + (i + 1)), el('button', { type: 'button', class: 'btn sm danger', disabled: q.subQuestions.length <= 1, onclick: () => { q.subQuestions.splice(i, 1); drawSubs(); } }, '删除小问')), st, el('div', { style: { height: '8px' } }), oe));
        });
        subsBox.appendChild(el('button', { type: 'button', class: 'btn sm', disabled: q.subQuestions.length >= 8, onclick: () => { q.subQuestions.push({ stem: '', options: ['', ''], answer: [] }); drawSubs(); } }, '+ 添加小问'));
      };
      drawSubs();
      const sj = q.subjective || { stem: '', full: 30, rubric: '' };
      const sjBox = el('div', { class: 'card violet mt14' },
        el('div', { class: 'fld' }, el('label', {}, '主观题题干（留空则本题不含主观题）'), (() => { const t = el('textarea', { class: 'inp', name: 'sjStem', maxlength: 500, style: { minHeight: '60px' }, placeholder: '例如：请给出你的处置方案与依据（以战队为单位提交，由多位评委打分取平均）' }); t.value = sj.stem || ''; return t; })()),
        el('div', { class: 'form-grid' }, num('sjFull', '主观题满分', sj.full || 30, 1, 500)),
        el('div', { class: 'fld' }, el('label', {}, '评分要点（给评委看）'), (() => { const t = el('textarea', { class: 'inp', name: 'sjRubric', maxlength: 1000, style: { minHeight: '60px' } }); t.value = sj.rubric || ''; return t; })()));
      dyn.append(el('div', { class: 'fld' }, el('label', {}, '情景标题', el('i', { class: 'no' }, '*')), stem),
        el('div', { class: 'fld' }, el('label', {}, '情景材料', el('i', { class: 'no' }, '*')), material),
        el('div', { class: 'fld' }, el('label', {}, '连环小问（每问 ' + q.score + ' 分，客观题自动判分）'), subsBox),
        el('div', { class: 'form-grid' }, num('score', '每个小问的分值', q.score, 1, 1000), num('timeLimit', '整题作答限时（秒）', q.timeLimit, 5, 900)),
        sjBox);
    }
  };
  typeSel.onchange = draw;
  draw();

  const m = modal({ title: isNew ? '新增题目' : '编辑题目 #' + q.id, width: 'lg', body,
    footer: [el('button', { class: 'btn', onclick: () => m.close() }, '取消'), el('button', { class: 'btn primary', onclick: async () => {
      if (!body.reportValidity()) return;
      const f = new FormData(body);
      const payload = { type: typeSel.value, categoryId: f.get('categoryId') || null, stem: f.get('stem'), score: f.get('score'), timeLimit: f.get('timeLimit') };
      if (payload.type !== 'scenario') {
        Object.assign(payload, { analysis: f.get('analysis'), buzzerWindow: f.get('buzzerWindow') || q.buzzerWindow, answerTime: f.get('answerTime') || q.answerTime }, optNode._get());
        if (!payload.answer.length) return toast('请至少标记一个正确答案', 'err');
      } else {
        payload.material = f.get('material');
        payload.subQuestions = subNodes.map(({ st, oe }) => Object.assign({ stem: st.value }, oe._get()));
        if (payload.subQuestions.some(s => !s.answer.length)) return toast('每个小问都需要标记正确答案', 'err');
        const sjStem = (f.get('sjStem') || '').trim();
        payload.subjective = sjStem ? { stem: sjStem, full: f.get('sjFull'), rubric: f.get('sjRubric') } : null;
        payload.analysis = q.analysis || '';
      }
      try {
        if (isNew) await api.post('/api/questions', payload); else await api.put('/api/questions/' + q.id, payload);
        m.close(); toast('题目已保存', 'ok'); loadCats(); load();
      } catch (err) { toast(err.message, 'err'); }
    } }, '保存')] });
}
$('#newBtn').onclick = () => openEditor(null);

// 一键放入示例题（17 道，含必答/抢答/情景），已存在的题干会跳过
$('#seedBtn').onclick = async () => {
  if (!await confirmDlg('放入一份示例题库（必答 10 道、抢答 5 道、情景 2 道），放进「示例题库」分类，之后可以随时删除。已存在的题目会自动跳过。', '导入示例题')) return;
  try {
    const d = await api.post('/api/questions/seed');
    await loadCats(); load();
    toast(d.inserted ? '已导入 ' + d.inserted + ' 道示例题' + (d.skipped ? '，跳过 ' + d.skipped + ' 道已存在的' : '') : '示例题已全部存在，无需重复导入', 'ok');
  } catch (e) { toast(e.message, 'err'); }
};

// ---------- Excel 导入 ----------
$('#tplBtn').onclick = () => api.download('/api/questions/template').catch(e => toast(e.message, 'err'));
$('#impBtn').onclick = () => {
  const fileInp = el('input', { type: 'file', accept: '.xlsx,.xls' });
  const drop = el('label', { class: 'drop' }, fileInp, el('div', { style: { fontSize: '15px', fontWeight: '700' } }, '点击选择或拖拽 Excel 文件到这里'), el('div', { class: 'muted small mt8' }, '仅支持模板格式：题型 | 分类 | 题干 | 选项A–F | 正确答案 | 分值 | 限时 …'));
  const result = el('div', {});
  let token = null;
  const commitBtn = el('button', { class: 'btn primary', disabled: true, onclick: async () => {
    if (!token) return;
    try { const d = await api.post('/api/questions/import/' + token + '/commit'); m.close(); toast('成功导入 ' + d.imported + ' 道题', 'ok'); loadCats(); load(); } catch (e) { toast(e.message, 'err'); }
  } }, '确认导入');
  const m = modal({ title: 'Excel 批量导入', width: 'lg', body: el('div', {}, el('p', { class: 'hint mb10' }, '第一步：', el('a', { href: '#', onclick: e => { e.preventDefault(); api.download('/api/questions/template'); } }, '下载模板'), '并按格式填写。第二步：上传后先预览校验结果。第三步：确认无误后写入题库。情景挑战题结构复杂，请在网页中手动创建。'), drop, result),
    footer: [el('button', { class: 'btn', onclick: () => m.close() }, '关闭'), commitBtn] });
  const handle = async file => {
    if (!file) return;
    result.innerHTML = ''; commitBtn.disabled = true; token = null;
    result.appendChild(el('div', { class: 'muted' }, '正在解析 ' + esc(file.name) + ' …'));
    try {
      const d = await api.post('/api/questions/import', { data: await fileToB64(file) });
      token = d.token;
      result.innerHTML = '';
      result.appendChild(el('div', { class: 'impSum' },
        el('div', { class: 'stat' }, el('div', { class: 'k' }, '总行数'), el('div', { class: 'v' }, d.total)),
        el('div', { class: 'stat' }, el('div', { class: 'k' }, '校验通过'), el('div', { class: 'v cy' }, d.okCount)),
        el('div', { class: 'stat' }, el('div', { class: 'k' }, '有问题'), el('div', { class: 'v ' + (d.errors.length ? 'no' : '') }, d.errors.length))));
      if (d.errors.length) result.append(el('div', { class: 'alert err', style: { marginTop: '12px' } }, '以下行不会被导入，请修正后重新上传：'), el('div', { class: 'impErr' }, d.errors.map(e => '第 ' + e.row + ' 行：' + esc(e.message)).join('\n')));
      if (d.okCount) {
        result.appendChild(el('div', { class: 'alert ok mt14' }, '校验通过的 ' + d.okCount + ' 道题可以导入。预览：'));
        result.appendChild(el('div', { class: 'tbl-wrap' }, el('table', { class: 'tbl' }, el('thead', {}, el('tr', {}, el('th', {}, '行'), el('th', {}, '题型'), el('th', {}, '题干'))),
          el('tbody', {}, d.preview.map(p => el('tr', {}, el('td', {}, p.row), el('td', {}, typeTag(p.type)), el('td', {}, esc(p.summary))))))));
        commitBtn.disabled = false;
      }
    } catch (e) { result.innerHTML = ''; result.appendChild(el('div', { class: 'alert err' }, e.message)); }
  };
  fileInp.onchange = () => handle(fileInp.files[0]);
  drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); handle(e.dataTransfer.files[0]); };
};

await loadCats();
load();
