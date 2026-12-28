/* Підробний Apps Script: віддає справжній index.html і відповідає як Code.gs.
   Потрібен, щоб ганяти клієнт у браузері без Google. */
const http = require('http'), fs = require('fs');
const PORT = 8732;
const SRC = __dirname + '/../check-list-master.html';

// кадрова таблиця в мініатюрі
const CAN = {
  mech:   { mech: true,  master: false, email: false },
  admin:  { mech: true,  master: true,  email: true  },
  master: { mech: false, master: true,  email: true  }
};
let attendanceAll = false, attendanceNoSchedule = false, attendanceFail = false;
const PEOPLE = [
  { pin: '8294', id: 'EMP-0032', user_id: 'U-006', name: 'Шута Олександра Сергіівна',
    roles: ['shift.master'], can: CAN.master },
  { pin: '2468', id: 'EMP-0007', user_id: 'U-003', name: 'Гора Андрій Олександрович',
    roles: ['mech.use'], can: CAN.mech },
  { pin: '9988', id: 'EMP-0062', user_id: 'U-000', name: 'Юрій Бузницький',
    roles: ['admin'], can: CAN.admin },
  // «1111» стоїть у двох — вхід має відхилятися для обох
  { pin: '1111', id: 'EMP-0006', user_id: 'U-005', name: 'Гончарук Ольга Михайлівна',
    roles: ['shift.master'], can: CAN.master },
  { pin: '1111', id: 'EMP-0018', user_id: '', name: 'Максімюк Анатолій Вікторович',
    roles: ['shift.master'], can: CAN.master }
];
const received = [];
let blockCors = false;
let fired = {};                     // emp_id → звільнений посеред сесії

const tokenFor = (p, dev) => 'T.' + p.id + '.' + (dev || '');
const bySession = (token, dev) => {
  const parts = String(token || '').split('.');
  if (parts[0] !== 'T' || parts[2] !== (dev || '')) return null;
  if (fired[parts[1]]) return null;
  return PEOPLE.find(p => p.id === parts[1]) || null;
};
const pub = p => ({ user_id: p.user_id, name: p.name, short_name: p.name, roles: p.roles, can: p.can });

const srv = http.createServer((req, res) => {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }

  // сторінка графіка порталу (schedule.html) з тим самим підміненим сервером
  if (req.method === 'GET' && req.url.startsWith('/schedule')) {
    const html = fs.readFileSync(__dirname + '/../schedule.html', 'utf8')
      .replace(/const GOOGLE_SCRIPT_URL = '[^']*'/, `const GOOGLE_SCRIPT_URL = 'http://127.0.0.1:${PORT}/exec'`)
      .replace('<style>', '<style>.hidden{display:none}');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(html);
  }
  if (req.method === 'GET' && req.url.startsWith('/app')) {
    const html = fs.readFileSync(SRC, 'utf8')
      .replace(/const GOOGLE_SCRIPT_URL = '[^']*'/, `const GOOGLE_SCRIPT_URL = 'http://127.0.0.1:${PORT}/exec'`)
      // Tailwind із CDN у пісочниці недоступний — підставляємо або зібраний CSS,
      // або мінімум, від якого залежить видимість елементів
      .replace('<style>', '<style>' + (process.env.TW_CSS
        ? fs.readFileSync(process.env.TW_CSS, 'utf8') : '.hidden{display:none}.flex{display:flex}'));
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(html);
  }
  // Імітація розгортання з доступом НЕ «Усі»: браузер не отримує
  // Access-Control-Allow-Origin і fetch падає ще до відповіді
  if (req.method === 'GET' && req.url.startsWith('/blockcors')) {
    blockCors = req.url.indexOf('off') === -1;
    res.writeHead(200, cors); return res.end(blockCors ? 'cors blocked' : 'cors ok');
  }
  // без Access-Control-Allow-Origin — рівно те, що бачить браузер,
  // коли Google веде запит на сторінку входу замість даних
  if (blockCors && req.method === 'POST') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end('<html>Sign in with Google</html>');
  }
  // список «хто не на зміні»: /attendance?n=0 — усі на місці, без параметра — 2 прогули + 1 поза графіком
  if (req.method === 'GET' && req.url.startsWith('/attendance')) {
    attendanceAll = req.url.indexOf('n=0') > -1;
    attendanceNoSchedule = req.url.indexOf('noschedule') > -1;   // як 01.11: «Поза графіком» у всіх
    attendanceFail = req.url.indexOf('fail') > -1;                // таблиця реєстрації не відповіла
    res.writeHead(200, cors); return res.end('ok');
  }
  if (req.method === 'GET' && req.url.startsWith('/reset')) {
    received.length = 0; fired = {};
    res.writeHead(200, cors); return res.end('ok');
  }
  if (req.method === 'GET' && req.url.startsWith('/fire/')) {
    fired[req.url.split('/')[2]] = true;
    res.writeHead(200, cors); return res.end('ok');
  }
  if (req.method === 'GET' && req.url.startsWith('/received')) {
    res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, cors));
    return res.end(JSON.stringify(received));
  }

  let body = '';
  req.on('data', c => body += c);
  req.on('end', () => {
    let p = {}; try { p = JSON.parse(body); } catch (e) {}
    const json = o => { res.writeHead(200, Object.assign({ 'Content-Type': 'application/json' }, cors));
                        res.end(JSON.stringify(o)); };
    const act = p.action || 'submit';

    if (act === 'login') {
      const hits = PEOPLE.filter(x => x.pin === String(p.pin || '').trim() && !fired[x.id]);
      if (!hits.length) return json({ ok: false, error: 'BAD_PIN', message: 'Невірний PIN' });
      if (hits.length > 1) return json({ ok: false, error: 'PIN_NOT_UNIQUE',
        message: 'Цей PIN закріплений за кількома працівниками. Зверніться до адміністратора, ' +
                 'щоб вам призначили власний PIN у кадровій таблиці.' });
      return json({ ok: true, token: tokenFor(hits[0], p.deviceId),
                    expires_at: Date.now() + 12 * 3600 * 1000, user: pub(hits[0]) });
    }
    if (act === 'getSchedule') {
      const u = bySession(p.token, p.deviceId);
      if (!u) return json({ ok: false, error: 'AUTH', message: 'Сесію завершено. Увійдіть за PIN.' });
      if (!u.can.master) return json({ ok: false, error: 'FORBIDDEN' });
      // другий місяць — поточний за Києвом, щоб сторінка, яка відкривається на сьогоднішньому місяці, мала дані
      const months = ['Жовтень 2026', (() => { const M = ['Січень','Лютий','Березень','Квітень','Травень','Червень','Липень','Серпень','Вересень','Жовтень','Листопад','Грудень'];
    const [y, m] = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Kyiv' }).format(new Date()).split('-').map(Number);
    const l = M[m - 1] + ' ' + y; return l === 'Жовтень 2026' ? 'Листопад 2026' : l; })()];
      const month = months.indexOf(p.monthYear) > -1 ? p.monthYear : null;
      if (!month) return json({ ok: false, error: 'NO_MONTH', message: 'Графіка за «' + p.monthYear + '» немає', months, month: p.monthYear });
      const [mn, yr] = month.split(' ');
      const days = new Date(Number(yr), ['Січень','Лютий','Березень','Квітень','Травень','Червень','Липень','Серпень','Вересень','Жовтень','Листопад','Грудень'].indexOf(mn) + 1, 0).getDate();
      return json({ ok: true, month, days, months, rows: [
        { name: 'Рашидов Талех Ядулла огли', position: 'Оператор котельні', group: 0, schedule: [{ day: 1, dVal: '1', nVal: '2' }] },
        { name: 'Гора Андрій Олександрович', position: 'механік зміни', group: 1, schedule: [{ day: 1, dVal: '1', nVal: '' }, { day: 2, dVal: '1', nVal: '' }] },
        { name: 'Садиріна Ольга Анатоліївна', position: 'варник соуса', group: 2, schedule: [{ day: 15, dVal: 'В', nVal: '' }] }] });
    }
    if (act === 'attendance') {
      const u = bySession(p.token, p.deviceId);
      if (!u) return json({ ok: false, error: 'AUTH', message: 'Сесію завершено. Увійдіть за PIN.' });
      if (!u.can.master) return json({ ok: false, error: 'FORBIDDEN' });
      if (attendanceFail) return json({ ok: false, message: 'Таблиця реєстрації недоступна' });
      if (attendanceNoSchedule) return json({ ok: true, report_at: '01.11.2026 09:01', fresh: true, present: 18,
        absent: [{ name: 'Козило Василь Вячеславович', position: 'Вантажник', status: "Не з'явився (Прогул)" }],
        offSchedule: Array.from({ length: 18 }, (_, i) => ({ name: 'Працівник ' + (i + 1), position: 'Працівник', status: '🟢 В процесі', start: '7:5' + (i % 10) })),
        legal: [{ name: 'Король Юрій Валерійович', position: 'оператор', status: 'Легально відсутній (Відпустка)' }] });
      return json(attendanceAll
        ? { ok: true, report_at: '27.10.2026 08:31', fresh: true, present: 22, absent: [], offSchedule: [], legal: [] }
        : { ok: true, report_at: '27.10.2026 08:31', fresh: true, present: 22,
            absent: [{ name: 'Козило Василь Вячеславович', position: 'Вантажник', status: "Не з'явився (Прогул)" },
                     { name: 'Кораблін Дмитро', position: 'Вантажник', status: "Не з'явився (Прогул)" }],
            offSchedule: [{ name: 'Загура Іван Борисович', position: 'варник соуса', status: '🟢 В процесі', start: '8:32' }],
            legal: [{ name: 'Гончарук Ольга Михайлівна', position: 'Майстер зміни', status: 'Легально відсутній (Відпустка)' }] });
    }
    if (act === 'whoami') {
      const u = bySession(p.token, p.deviceId);
      return u ? json({ ok: true, user: pub(u) })
               : json({ ok: false, error: 'AUTH', message: 'Сесію завершено. Увійдіть за PIN.' });
    }
    if (act === 'submit') {
      const u = bySession(p.token, p.deviceId);
      if (!u) return json({ ok: false, error: 'AUTH', message: 'Сесію завершено. Увійдіть за PIN.' });
      const need = p.role === 'Майстер' ? 'master' : 'mech';
      if (!u.can[need]) return json({ ok: false, error: 'FORBIDDEN',
        message: 'Ваша роль не дає права здавати цей чек-лист' });
      // _author — це те, що визначив «сервер»; _clientAuthor фіксує, чи клієнт
      // узагалі надсилав щось про автора (не має надсилати)
      received.push(Object.assign({}, p, { _author: u.name, _clientAuthor: p._author || null }));
      return json({ ok: true, report_id: p.report_id, counts: { ok: p.items.length }, warnings: [] });
    }
    json({ ok: false, error: 'unknown action: ' + act });
  });
});
srv.listen(PORT, '127.0.0.1', () => console.log('mock on ' + PORT));
