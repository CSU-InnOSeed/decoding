import { api, guard } from './lib/api.js';
import { $, toast, topbar } from './lib/ui.js';

const me = await guard(['owner']);
if (!me) await new Promise(() => {});   // 未登录或角色不符：页面正在跳转，停在这里不再往下执行（不产生报错）
topbar('settings.html');
const ta = $('#words'), save = $('#saveBtn');
let orig = [];
ta.addEventListener('input', () => { save.disabled = false; });
try {
  const d = await api.get('/api/matches/sys/settings');
  orig = d.sensitiveWords; ta.value = orig.join('\n'); count();
} catch (e) { toast(e.message, 'err'); }
function count() { const n = ta.value.split('\n').map(s => s.trim()).filter(Boolean).length; $('#cnt').textContent = '共 ' + n + ' 个词'; }
ta.addEventListener('input', count);
save.onclick = async () => {
  const words = ta.value.split('\n').map(s => s.trim()).filter(Boolean);
  try { await api.put('/api/matches/sys/settings', { sensitiveWords: words }); orig = words; save.disabled = true; toast('已保存，立即生效', 'ok'); } catch (e) { toast(e.message, 'err'); }
};
try {
  const h = await api.get('/api/health');
  $('#info').innerHTML = '服务器时间：' + new Date(h.time).toLocaleString('zh-CN') + '<br>数据存储：SQLite 文件（data/app.db），请定期备份该文件。';
} catch (e) { $('#info').textContent = e.message; }
