const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '42';
const APP_VERSION = '4.16-roll20-bridge-renamed';

// Три персонажа: жрец, чародей и колдун.
const CHARS = ['illia', 'sorcerer', 'diana'];

// Страницу отдаём без кэша: иначе после обновления браузер показывает старый index.html,
// и выглядит это как «архив не встал».
app.use(express.static(path.join(__dirname, 'public'), {
    setHeaders(res, filePath) {
        if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            res.setHeader('Pragma', 'no-cache');
        }
    }
}));
app.use(express.json({ limit: '20mb' }));

// Кошелёк: медные, серебряные, золотые, платиновые монеты (cp, sp, gp, pp).
const COIN_KEYS = ['cp', 'sp', 'gp', 'pp'];
const COIN_LABELS = { cp: 'Медь', sp: 'Серебро', gp: 'Золото', pp: 'Платина' };

function emptyBalances() {
    return { cp: 0, sp: 0, gp: 0, pp: 0 };
}

// Курс D&D: 10 медных = 1 серебряная, 10 серебряных = 1 золотая, 10 золотых = 1 платиновая.
// Поэтому платёж можно собрать из любых монет: считаем всё в меди.
function copperValue(b) {
    b = b || {};
    return (Number(b.cp) || 0) + (Number(b.sp) || 0) * 10 + (Number(b.gp) || 0) * 100 + (Number(b.pp) || 0) * 1000;
}

// Раскладывает сумму в меди обратно по монетам, от старшей к младшей.
function coinsFromCopper(total) {
    const out = emptyBalances();
    let left = Math.max(0, Math.round(Number(total) || 0));
    out.pp = Math.floor(left / 1000); left -= out.pp * 1000;
    out.gp = Math.floor(left / 100); left -= out.gp * 100;
    out.sp = Math.floor(left / 10); left -= out.sp * 10;
    out.cp = left;
    return out;
}

function emptyWallet() {
    return {
        // Счёт по умолчанию: игрок может завести несколько — кошелёк, отложенное, банк.
        accounts: [{ id: newId(), name: 'Кошелёк', balances: emptyBalances(), note: '' }],
        owed: [],   // персонажу должны
        owes: []    // персонаж должен
    };
}

function emptyWorld() {
    // Страна -> город -> здание -> люди.
    return { countries: [] };
}

function emptyChar() {
    return {
        spells: [],
        inventory: [],
        slots: {},
        arcana: {},          // таинственные арканумы колдуна: {'6 круг': {used, name}, ...}
        sorceryPoints: 0,
        notes: [],
        wallet: emptyWallet()
    };
}

// ── Таблица критов (1 и 20) по всей партии ──────────────────────────────
// Одна на всех: смотрят все, правит только администратор.
const CRIT_FIELDS = ['c1atk', 'c1chk', 'c20atk', 'c20chk'];

// Числа из листа «КРИТ 20 / КРИТ 1». Нужны только для первого запуска:
// в старом data.json этой таблицы ещё нет, и без заготовки пришлось бы
// вбивать двенадцать строк руками. Дальше всё правится на вкладке.
const CRIT_SEED = [
    { name: 'Артур',        c1atk: 6,  c1chk: 11,  c20atk: 1,  c20chk: 13 },
    { name: 'Иллия',        c1atk: 11, c1chk: 76,  c20atk: 11, c20chk: 63 },
    { name: 'Диана',        c1atk: 54, c1chk: 139, c20atk: 92, c20chk: 141 },
    { name: 'Идалин',       c1atk: 12, c1chk: 130, c20atk: 9,  c20chk: 107 },
    { name: 'Кайя',         c1atk: 1,  c1chk: 3,   c20atk: 0,  c20chk: 2 },
    { name: 'Кинг',         c1atk: 0,  c1chk: 2,   c20atk: 1,  c20chk: 2 },
    { name: 'Уру',          c1atk: 0,  c1chk: 0,   c20atk: 2,  c20chk: 0 },
    { name: 'Данхейм',      c1atk: 1,  c1chk: 10,  c20atk: 1,  c20chk: 4 },
    { name: 'Фумиацу',      c1atk: 0,  c1chk: 0,   c20atk: 0,  c20chk: 1 },
    { name: 'Тед',          c1atk: 0,  c1chk: 2,   c20atk: 1,  c20chk: 3 },
    { name: 'Филдо',        c1atk: 0,  c1chk: 0,   c20atk: 0,  c20chk: 2 },
    { name: 'Грид корабль', c1atk: 1,  c1chk: 0,   c20atk: 3,  c20chk: 0 }
];

function defaultCritCharacters() {
    return CRIT_SEED.map(c => ({
        id: newId(),
        name: c.name,
        c1atk: c.c1atk, c1chk: c.c1chk,
        c20atk: c.c20atk, c20chk: c.c20chk,
        dead: false
    }));
}

function emptyCritTable() {
    return { characters: defaultCritCharacters() };
}

function normCritNum(value) {
    const n = Math.trunc(Number(value));
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(999999, n);
}

function normCritTable(input) {
    // Таблицы ещё нет (старый data.json) — заполняем заготовкой.
    // Пустой массив уважаем: значит, все строки действительно удалили.
    if (!input || typeof input !== 'object' || !Array.isArray(input.characters)) {
        return { characters: defaultCritCharacters() };
    }
    return {
        characters: input.characters
            .filter(c => c && typeof c === 'object')
            .slice(0, 200)
            .map(c => {
                const out = {
                    id: typeof c.id === 'string' && c.id ? c.id : newId(),
                    name: asText(c.name, 120).trim() || 'Без имени',
                    dead: !!c.dead
                };
                CRIT_FIELDS.forEach(f => { out[f] = normCritNum(c[f]); });
                return out;
            })
    };
}

function emptyData() {
    return {
        illia: emptyChar(),
        sorcerer: emptyChar(),
        diana: emptyChar(),
        mapPins: [],
        world: emptyWorld(),
        critTable: emptyCritTable(),
        // Всё, что присылает мост grimoire-r20.user.js: лента бросков, очередь хода и параметры анкет.
        roll20: { rolls: [], turnorder: [], stats: [] },
        activity: []          // последние правки: кто что менял. Видит только администратор.
    };
}

// Пароли гостей: каждый видит и правит только своего персонажа.
const GUEST_PASSWORDS = {
    'утяпроклята': 'illia',
    'халидпроклят': 'sorcerer',
    'дианабогиня': 'diana'
};

// Имена персонажей для журнала правок.
const CHAR_TITLES = { illia: 'Иллия', sorcerer: 'Идалин', diana: 'Диана' };
const ACTIVITY_LIMIT = 200;
const ROLL20_LIMIT = 300;   // сколько последних бросков из Roll20 храним
const ROLL20_TURN_LIMIT = 100;  // записей в очереди хода
const ROLL20_STAT_LIMIT = 60;   // персонажей с параметрами анкет

let allData = emptyData();

function isCharType(value) {
    return CHARS.includes(value);
}

function newId() {
    return crypto.randomUUID();
}

function asText(value, limit = 20000) {
    return typeof value === 'string' ? value.slice(0, limit) : '';
}

function clampInt(value, min, max, fallback) {
    const n = Math.trunc(Number(value));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
}

function normBalances(input) {
    const out = emptyBalances();
    if (!input || typeof input !== 'object') return out;
    for (const key of COIN_KEYS) out[key] = clampInt(input[key], -100000000, 100000000, 0);
    return out;
}

function normAccounts(input) {
    if (!Array.isArray(input)) return [];
    return input.filter(a => a && typeof a === 'object').map(a => ({
        id: typeof a.id === 'string' && a.id ? a.id : newId(),
        name: asText(a.name, 80).trim() || 'Счёт',
        balances: normBalances(a.balances),
        note: asText(a.note, 500)
    }));
}

function normDebts(input) {
    if (!Array.isArray(input)) return [];
    return input.filter(d => d && typeof d === 'object').map(d => ({
        id: typeof d.id === 'string' && d.id ? d.id : newId(),
        who: asText(d.who, 120).trim() || 'Без имени',
        balances: normBalances(d.balances),
        note: asText(d.note, 500),
        createdAt: asText(d.createdAt, 40) || new Date().toISOString()
    }));
}

function normWallet(input) {
    const out = emptyWallet();
    if (!input || typeof input !== 'object') return out;
    const accounts = normAccounts(input.accounts);
    out.accounts = accounts.length ? accounts : emptyWallet().accounts;
    out.owed = normDebts(input.owed);
    out.owes = normDebts(input.owes);
    return out;
}

// Рюкзак: у каждого предмета есть количество и единица измерения,
// иначе «сколько и чего лежит» не отследить.
function normInventory(input) {
    if (!Array.isArray(input)) return [];
    return input.filter(i => i && typeof i === 'object').map(i => ({
        id: typeof i.id === 'string' && i.id ? i.id : newId(),
        name: asText(i.name, 200).trim() || 'Без названия',
        qty: clampInt(i.qty === undefined ? 1 : i.qty, 0, 1000000, 1),
        unit: asText(i.unit, 20).trim() || 'шт',
        category: i.category === 'planned' ? 'planned' : 'backpack',
        note: asText(i.note, 1000)
    }));
}

function normPeople(input) {
    if (!Array.isArray(input)) return [];
    return input.filter(p => p && typeof p === 'object').map(p => ({
        id: typeof p.id === 'string' && p.id ? p.id : newId(),
        name: asText(p.name, 120).trim() || 'Без имени',
        role: asText(p.role, 120),
        description: asText(p.description, 4000)
    }));
}

function normBuildings(input) {
    if (!Array.isArray(input)) return [];
    return input.filter(b => b && typeof b === 'object').map(b => ({
        id: typeof b.id === 'string' && b.id ? b.id : newId(),
        name: asText(b.name, 120).trim() || 'Без названия',
        type: asText(b.type, 40) || 'здание',
        description: asText(b.description, 4000),
        people: normPeople(b.people)
    }));
}

function normCities(input) {
    if (!Array.isArray(input)) return [];
    return input.filter(c => c && typeof c === 'object').map(c => ({
        id: typeof c.id === 'string' && c.id ? c.id : newId(),
        name: asText(c.name, 120).trim() || 'Без названия',
        description: asText(c.description, 4000),
        buildings: normBuildings(c.buildings)
    }));
}

function normWorld(input) {
    const out = emptyWorld();
    if (!input || typeof input !== 'object' || !Array.isArray(input.countries)) return out;
    out.countries = input.countries.filter(c => c && typeof c === 'object').map(c => ({
        id: typeof c.id === 'string' && c.id ? c.id : newId(),
        name: asText(c.name, 120).trim() || 'Без названия',
        description: asText(c.description, 4000),
        cities: normCities(c.cities)
    }));
    return out;
}

// Приводит любую структуру к ожидаемой форме, не падая на отсутствующих полях.
// ── Броски из Roll20 ────────────────────────────────────────────────────────────
// Присылает мост-скрипт (grimoire-r20.user.js): кто, формула, итог, выпавшие d20
// и признак крита. Это только витрина последних бросков — на остальные данные не влияет.
function normD20List(input) {
    if (!Array.isArray(input)) return [];
    return input.slice(0, 20).map(v => Math.trunc(Number(v))).filter(v => Number.isFinite(v));
}

function normRoll20Roll(r) {
    const total = Number(r.total);
    return {
        id: asText(r.id, 120).replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 80) || newId(),
        at: asText(r.at, 40) || new Date().toISOString(),
        who: asText(r.who, 120).trim() || 'Неизвестный',
        label: asText(r.label, 200).trim(),
        formula: asText(r.formula, 200).trim(),
        total: Number.isFinite(total) ? total : null,
        d20: normD20List(r.d20),
        crit: r.crit === 'success' || r.crit === 'fail' ? r.crit : null,
        game: asText(r.game, 120).trim(),   // название игры Roll20, откуда бросок (мост подставляет сам)
        recorded: normRoll20Recorded(r.recorded)
    };
}

// Если бросок уже записали в таблицу критов, помним куда: чтобы не записать его дважды
// и чтобы было видно, какой персонаж и какой столбец получил +1.
function normRoll20Recorded(input) {
    if (!input || typeof input !== 'object') return null;
    const field = CRIT_FIELDS.includes(input.field) ? input.field : '';
    if (!field) return null;
    return {
        charId: asText(input.charId, 120),
        charName: asText(input.charName, 120).trim(),
        field,
        at: asText(input.at, 40) || new Date().toISOString()
    };
}

// Запись очереди хода Roll20: имя и инициатива. Первая запись списка — тот, кто ходит сейчас.
function normTurnOrderEntry(e) {
    if (!e || typeof e !== 'object') return null;
    const pr = Number(e.pr);
    return {
        name: asText(e.name, 80).trim() || '—',
        pr: Number.isFinite(pr) ? pr : null
    };
}

// Параметры анкет: [{ charId, name, attrs: { hp: { current, max }, ac: { current, max }, … } }]
function normRoll20Stats(input) {
    if (!Array.isArray(input)) return [];
    return input.filter(s => s && typeof s === 'object').slice(0, ROLL20_STAT_LIMIT).map(s => {
        const attrs = {};
        const src = (s.attrs && typeof s.attrs === 'object' && !Array.isArray(s.attrs)) ? s.attrs : {};
        Object.keys(src).slice(0, 40).forEach(k => {
            const key = asText(k, 60).trim();
            const v = src[k];
            if (!key || !v || typeof v !== 'object') return;
            attrs[key] = { current: asText(v.current, 40).trim(), max: asText(v.max, 40).trim() };
        });
        return { charId: asText(s.charId, 120), name: asText(s.name, 120).trim(), attrs };
    }).filter(s => Object.keys(s.attrs).length);
}

function normRoll20(input) {
    const list = input && Array.isArray(input.rolls) ? input.rolls : [];
    const turn = input && Array.isArray(input.turnorder) ? input.turnorder : [];
    return {
        rolls: list.filter(r => r && typeof r === 'object').slice(-ROLL20_LIMIT).map(normRoll20Roll),
        turnorder: turn.map(normTurnOrderEntry).filter(Boolean).slice(0, ROLL20_TURN_LIMIT),
        stats: normRoll20Stats(input && input.stats)
    };
}

function normalizeData(input) {
    const out = emptyData();
    if (!input || typeof input !== 'object') return out;

    for (const charType of CHARS) {
        const src = input[charType];
        if (!src || typeof src !== 'object') continue;

        out[charType].spells = Array.isArray(src.spells) ? src.spells.filter(s => s && typeof s === 'object') : [];
        out[charType].inventory = normInventory(src.inventory);
        out[charType].wallet = normWallet(src.wallet);
        out[charType].slots = (src.slots && typeof src.slots === 'object' && !Array.isArray(src.slots)) ? src.slots : {};
        out[charType].arcana = (src.arcana && typeof src.arcana === 'object' && !Array.isArray(src.arcana)) ? src.arcana : {};
        out[charType].sorceryPoints = Number(src.sorceryPoints) || 0;
        out[charType].notes = Array.isArray(src.notes)
            ? src.notes.filter(n => n && typeof n === 'object').map(n => ({
                id: typeof n.id === 'string' && n.id ? n.id : newId(),
                title: asText(n.title, 200),
                body: asText(n.body, 20000),
                createdAt: asText(n.createdAt, 40) || new Date().toISOString(),
                updatedAt: asText(n.updatedAt, 40) || new Date().toISOString()
            }))
            : [];
    }

    out.world = normWorld(input.world);

    out.critTable = normCritTable(input.critTable);

    out.roll20 = normRoll20(input.roll20);

    out.mapPins = Array.isArray(input.mapPins)
        ? input.mapPins.filter(p => p && typeof p === 'object').map(p => ({
            id: typeof p.id === 'string' && p.id ? p.id : newId(),
            x: Math.min(100, Math.max(0, Number(p.x) || 0)),
            y: Math.min(100, Math.max(0, Number(p.y) || 0)),
            title: asText(p.title, 120) || 'Без названия',
            type: asText(p.type, 30) || 'место',
            description: asText(p.description, 4000),
            createdAt: asText(p.createdAt, 40) || new Date().toISOString()
        }))
        : [];

    out.activity = Array.isArray(input.activity)
        ? input.activity.filter(a => a && typeof a === 'object').slice(-ACTIVITY_LIMIT).map(a => ({
            at: asText(a.at, 40),
            who: asText(a.who, 60),
            text: asText(a.text, 300)
        }))
        : [];

    return out;
}

function loadData() {
    if (!fs.existsSync(DATA_FILE)) {
        saveData();
        console.log('✨ Создан новый файл data.json');
        return;
    }
    try {
        const rawData = fs.readFileSync(DATA_FILE, 'utf8');
        const parsed = JSON.parse(rawData);
        allData = normalizeData(parsed);
        // Таблица критов появилась в 4.2. Если её в файле ещё нет — сразу записываем,
        // иначе «📥 Экспорт» отдаст файл без таблицы, и после переноса числа заведутся заново.
        if (!parsed || typeof parsed !== 'object' || !parsed.critTable || !parsed.roll20
            || !Array.isArray(parsed.roll20.turnorder) || !Array.isArray(parsed.roll20.stats)) {
            saveData();
        }
        const counts = CHARS.map(c => `${c}: ${allData[c].spells.length}`).join(', ');
        console.log(`📦 Данные загружены (${counts}, точек на карте: ${allData.mapPins.length}, стран: ${allData.world.countries.length}, криты: ${allData.critTable.characters.length} чел.)`);
    } catch (e) {
        const brokenName = `data.broken-${Date.now()}.json`;
        try {
            fs.copyFileSync(DATA_FILE, path.join(__dirname, brokenName));
            console.error(`⚠️ Ошибка чтения data.json: ${e.message}. Копия: ${brokenName}`);
        } catch (copyErr) {
            console.error('⚠️ Ошибка чтения data.json:', e);
        }
        allData = emptyData();
    }
}

// Атомарная запись: временный файл + rename, чтобы обрыв не портил данные.
function saveData() {
    const tmpFile = `${DATA_FILE}.tmp`;
    try {
        fs.writeFileSync(tmpFile, JSON.stringify(allData, null, 2), 'utf8');
        fs.renameSync(tmpFile, DATA_FILE);
        return true;
    } catch (e) {
        console.error('❌ Ошибка сохранения data.json:', e);
        return false;
    }
}

// Сохраняет и честно сообщает клиенту, если запись не удалась:
// молчаливая потеря данных хуже, чем видимая ошибка.
function persist(socket, op) {
    if (saveData()) {
        if (socket && op) socket.emit('op_ok', { op });
        return true;
    }
    if (socket) {
        socket.emit('server_error', 'Не удалось записать data.json. Проверьте права на файл и свободное место.');
    }
    return false;
}

loadData();

// ---------------------------------------------------------------- REST
// Диагностика: открыть в браузере, чтобы понять, какой сервер запущен и куда пишутся данные.
app.get('/api/health', (req, res) => {
    let writable = false;
    try {
        fs.accessSync(__dirname, fs.constants.W_OK);
        writable = true;
    } catch (e) {
        writable = false;
    }
    const counts = {};
    for (const charType of CHARS) {
        counts[charType] = {
            spells: allData[charType].spells.length,
            inventory: allData[charType].inventory.length,
            notes: allData[charType].notes.length,
            walletAccounts: allData[charType].wallet.accounts.length,
            debts: allData[charType].wallet.owed.length + allData[charType].wallet.owes.length
        };
    }
    res.json({
        version: APP_VERSION,
        ok: true,
        chars: counts,
        mapPins: allData.mapPins.length,
        countries: allData.world.countries.length,
        critChars: allData.critTable.characters.length,
        roll20Rolls: allData.roll20.rolls.length,
        roll20TurnOrder: allData.roll20.turnorder.length,
        roll20Stats: allData.roll20.stats.length,
        roll20Probe: roll20Probe.length,
        port: PORT,
        roll20KeyRequired: Boolean(process.env.ROLL20_KEY),
        dataFile: DATA_FILE,
        dataFileExists: fs.existsSync(DATA_FILE),
        writable,
        adminPasswordFromEnv: Boolean(process.env.ADMIN_PASSWORD),
        uptimeSec: Math.round(process.uptime())
    });
});

app.get('/api/export-data', (req, res) => {
    res.download(DATA_FILE, 'data.json');
});

app.post('/api/import-data', (req, res) => {
    const password = req.get('x-admin-password') || (req.body && req.body.password);
    if (password !== ADMIN_PASSWORD) {
        return res.status(403).json({ success: false, message: 'Неверный пароль администратора!' });
    }
    try {
        const payload = req.body && req.body.data ? req.body.data : req.body;
        if (!payload || typeof payload !== 'object' || !payload.illia || !payload.sorcerer) {
            return res.status(400).json({ success: false, message: 'Неверный формат данных!' });
        }
        allData = normalizeData(payload);
        if (!saveData()) {
            return res.status(500).json({ success: false, message: 'Не удалось записать data.json!' });
        }
        io.emit('update_data', allData);
        return res.json({ success: true, message: 'Данные успешно импортированы!' });
    } catch (e) {
        return res.status(500).json({ success: false, message: e.message });
    }
});

// ---------------------------------------------------------------- Roll20
// Мост из браузера (grimoire-r20.user.js) присылает сюда броски из чата Roll20.
// Если на сервере задан ROLL20_KEY — нужен тот же ключ в заголовке x-roll20-key (или в body.key).
app.use('/api/roll20', (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-roll20-key');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
});

function roll20KeyOk(req) {
    if (!process.env.ROLL20_KEY) return true;
    const key = req.get('x-roll20-key') || (req.body && req.body.key) || '';
    return key === process.env.ROLL20_KEY;
}

app.post('/api/roll20/rolls', (req, res) => {
    if (!roll20KeyOk(req)) {
        return res.status(403).json({ success: false, message: 'Неверный ключ Roll20 (x-roll20-key).' });
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const incoming = Array.isArray(body.rolls) ? body.rolls : (body.roll ? [body.roll] : []);
    if (!incoming.length) {
        return res.status(400).json({ success: false, message: 'Пусто: нужен массив rolls.' });
    }
    const known = new Set(allData.roll20.rolls.map(r => r.id));
    const fresh = [];
    for (const raw of incoming.slice(0, 100)) {
        if (!raw || typeof raw !== 'object') continue;
        const roll = normRoll20Roll(raw);
        if (known.has(roll.id)) continue;
        known.add(roll.id);
        fresh.push(roll);
    }
    if (fresh.length) {
        allData.roll20.rolls.push(...fresh);
        if (allData.roll20.rolls.length > ROLL20_LIMIT) {
            allData.roll20.rolls = allData.roll20.rolls.slice(-ROLL20_LIMIT);
        }
        if (!saveData()) {
            return res.status(500).json({ success: false, message: 'Не удалось записать data.json.' });
        }
        io.emit('update_data', allData);
    }
    return res.json({ success: true, added: fresh.length, total: allData.roll20.rolls.length });
});

app.get('/api/roll20/rolls', (req, res) => {
    const limit = clampInt(req.query.limit, 1, ROLL20_LIMIT, 50);
    const game = asText(req.query.game, 120).trim();
    const all = allData.roll20.rolls;
    const games = Array.from(new Set(all.map(r => r.game).filter(Boolean)));
    const list = game ? all.filter(r => r.game === game) : all;
    res.json({ rolls: list.slice(-limit), total: list.length, games });
});

// Очередь хода из Roll20 (мост шлёт её, когда она меняется в Turn Tracker).
app.post('/api/roll20/turnorder', (req, res) => {
    if (!roll20KeyOk(req)) {
        return res.status(403).json({ success: false, message: 'Неверный ключ Roll20 (x-roll20-key).' });
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (!Array.isArray(body.turnorder)) {
        return res.status(400).json({ success: false, message: 'Нужен массив turnorder.' });
    }
    allData.roll20.turnorder = body.turnorder.map(normTurnOrderEntry).filter(Boolean).slice(0, ROLL20_TURN_LIMIT);
    if (!saveData()) {
        return res.status(500).json({ success: false, message: 'Не удалось записать data.json.' });
    }
    io.emit('update_data', allData);
    return res.json({ success: true, count: allData.roll20.turnorder.length });
});

// Параметры анкет персонажей из Roll20 (атрибуты листов: hp, ac, level…).
app.post('/api/roll20/stats', (req, res) => {
    if (!roll20KeyOk(req)) {
        return res.status(403).json({ success: false, message: 'Неверный ключ Roll20 (x-roll20-key).' });
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (!Array.isArray(body.stats)) {
        return res.status(400).json({ success: false, message: 'Нужен массив stats.' });
    }
    allData.roll20.stats = normRoll20Stats(body.stats);
    if (!saveData()) {
        return res.status(500).json({ success: false, message: 'Не удалось записать data.json.' });
    }
    io.emit('update_data', allData);
    return res.json({ success: true, count: allData.roll20.stats.length });
});

// Всё, что мост знает о бое: очередь хода и параметры анкет.
app.get('/api/roll20/state', (req, res) => {
    res.json({ turnorder: allData.roll20.turnorder, stats: allData.roll20.stats });
});

// Диагностика моста: образцы сообщений Roll20, которые не удалось разобрать.
// Живёт в памяти процесса, в data.json не пишется; читается по GET /api/roll20/probe.
const roll20Probe = [];
// Эти виды проб заменяют друг друга (держитcя только последняя), чтобы список не забивался.
const PROBE_SINGLE_KINDS = ['hello', 'ws', 'stats'];
app.post('/api/roll20/probe', (req, res) => {
    if (!roll20KeyOk(req)) {
        return res.status(403).json({ success: false, message: 'Неверный ключ Roll20 (x-roll20-key).' });
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const samples = Array.isArray(body.samples) ? body.samples : (body.sample ? [body.sample] : []);
    samples.forEach(s => {
        if (!s || typeof s !== 'object') return;
        const kind = asText(s.kind, 40).trim();
        if (PROBE_SINGLE_KINDS.includes(kind)) {
            const i = roll20Probe.findIndex(p => p.kind === kind);
            if (i !== -1) roll20Probe.splice(i, 1);
        }
        roll20Probe.push({ at: new Date().toISOString(), kind, text: asText(s.text, 20000) });
    });
    while (roll20Probe.length > 60) roll20Probe.shift();
    if (samples.length) console.log(`  📡 проба моста: ${samples.map(s => (s && s.kind) || '?').join(', ')} (всего ${roll20Probe.length})`);
    return res.json({ success: true, stored: roll20Probe.length });
});

app.get('/api/roll20/probe', (req, res) => {
    res.json({ samples: roll20Probe });
});

// ---------------------------------------------------------------- сокеты
function on(socket, event, handler) {
    socket.on(event, (payload) => {
        try {
            handler(payload && typeof payload === 'object' ? payload : {});
        } catch (e) {
            console.error(`❌ Ошибка в обработчике "${event}":`, e);
            socket.emit('server_error', 'Не удалось выполнить действие: неверные данные.');
        }
    });
}

function requireAdmin(socket, password) {
    if (password !== ADMIN_PASSWORD) {
        socket.emit('auth_error', 'Неверный пароль администратора!');
        return false;
    }
    return true;
}

// Кто этот клиент: администратор, гость со своим персонажем, или никто.
// Какому персонажу принадлежит пароль. Регистр не важен: игрок может набрать
// пароль с большой буквы, и это не должно стоить ему прав на свои данные.
function guestCharFor(password) {
    const typed = typeof password === 'string' ? password.trim() : '';
    if (!typed) return null;
    return GUEST_PASSWORDS[typed] || GUEST_PASSWORDS[typed.toLowerCase()] || null;
}

function identify(password) {
    const typed = typeof password === 'string' ? password.trim() : '';
    if (typed && typed === ADMIN_PASSWORD) return { role: 'admin', char: null };
    const guest = guestCharFor(typed);
    if (guest) return { role: 'guest', char: guest };
    return { role: 'guest', char: null };
}

function isAdminRequest(socket, password) {
    if (typeof password === 'string' && password === ADMIN_PASSWORD) return true;
    return Boolean(socket.identity && socket.identity.role === 'admin');
}

// Игрок правит свой кошелёк и рюкзак сам, не дожидаясь администратора.
function canEditChar(socket, charType, password) {
    if (isAdminRequest(socket, password)) return true;
    if (socket.identity && socket.identity.char === charType) return true;
    // Запасной путь: клиент прикладывает свой пароль к каждому изменению, поэтому
    // право подтверждается, даже если личность не успела установиться после
    // переподключения сокета.
    return guestCharFor(password) === charType;
}

// Кто это сделал — для журнала правок: админ подписывается как администратор,
// игрок — именем своего персонажа.
function actorTitle(socket, password) {
    if (isAdminRequest(socket, password)) return 'Администратор';
    const ch = (socket.identity && socket.identity.char) || guestCharFor(password);
    return ch ? (CHAR_TITLES[ch] || ch) : 'Гость';
}

// Журнал правок: последние изменения в data.json, старое вытесняется.
// Одинаковые записи подряд не копим: правка монет шлёт save_wallet на каждое
// поле, и без склейки журнал бы утонул в «обновил(а) кошелёк».
function logActivity(socket, password, text) {
    if (!Array.isArray(allData.activity)) allData.activity = [];
    const who = actorTitle(socket, password);
    const now = Date.now();
    const last = allData.activity[allData.activity.length - 1];
    if (last && last.who === who && last.text === text && (now - new Date(last.at).getTime()) < 5 * 60 * 1000) {
        last.at = new Date(now).toISOString();
        return;
    }
    allData.activity.push({ at: new Date(now).toISOString(), who, text: asText(text, 300) });
    if (allData.activity.length > ACTIVITY_LIMIT) allData.activity = allData.activity.slice(-ACTIVITY_LIMIT);
}

function validSpellIndex(charType, index) {
    return isCharType(charType)
        && Number.isInteger(index)
        && index >= 0
        && index < allData[charType].spells.length;
}

io.on('connection', (socket) => {
    console.log('✨ Пользователь подключён');
    socket.emit('init_data', allData);

    // Отпечаток версии: по нему страница понимает, что запущен старый сервер.
    // Одних ключей в data.json недостаточно — файл мог быть записан новым сервером.
    socket.emit('server_meta', {
        version: APP_VERSION,
        chars: CHARS,
        features: ['notes', 'map', 'world', 'wallet', 'inventory-qty', 'arcana', 'crit', 'session', 'favorites', 'roll20', 'roll20-game', 'roll20-turn', 'roll20-stats', 'roll20-probe']
    });

    on(socket, 'get_meta', () => {
        socket.emit('server_meta', { version: APP_VERSION, chars: CHARS, features: ['notes', 'map', 'world', 'wallet', 'inventory-qty', 'arcana', 'crit', 'session', 'favorites', 'roll20', 'roll20-game', 'roll20-turn', 'roll20-stats', 'roll20-probe'] });
    });

    // Журнал правок — только администратору.
    on(socket, 'get_activity', ({ password }) => {
        if (!isAdminRequest(socket, password)) return;
        socket.emit('activity_log', Array.isArray(allData.activity) ? allData.activity : []);
    });

    // Пароль администратора проверяет сервер, а не браузер:
    // тогда ADMIN_PASSWORD из окружения работает, и клиенту не нужно его угадывать.
    on(socket, 'check_admin', ({ password }) => {
        if (password === ADMIN_PASSWORD) {
            socket.emit('admin_ok');
        } else {
            socket.emit('admin_rejected');
        }
    });

    on(socket, 'toggle_prepared', ({ charType, index, password }) => {
        if (!validSpellIndex(charType, index)) return;
        if (!canEditChar(socket, charType, password)) return;
        const spell = allData[charType].spells[index];
        spell.prepared = spell.prepared === 'Да' ? 'Нет' : 'Да';
        persist(socket);
        io.emit('update_data', allData);
    });

    // Звёздочка «избранное» — личная отметка персонажа, как «подготовлено»:
    // правит владелец (или админ).
    on(socket, 'toggle_favorite', ({ charType, index, password }) => {
        if (!validSpellIndex(charType, index)) return;
        if (!canEditChar(socket, charType, password)) return;
        const spell = allData[charType].spells[index];
        spell.favorite = !spell.favorite;
        persist(socket);
        io.emit('update_data', allData);
    });

    on(socket, 'update_mat_status', ({ charType, index, status, password }) => {
        if (!validSpellIndex(charType, index)) return;
        if (!canEditChar(socket, charType, password)) return;
        allData[charType].spells[index].mat_status = status;
        persist(socket);
        io.emit('update_data', allData);
    });

    on(socket, 'update_material_owned', ({ charType, index, materialOwned, password }) => {
        if (!validSpellIndex(charType, index)) return;
        if (!canEditChar(socket, charType, password)) return;
        allData[charType].spells[index].material_owned = materialOwned;
        persist(socket);
        io.emit('update_data', allData);
    });

    on(socket, 'update_slots', ({ charType, slots, password }) => {
        if (!isCharType(charType) || !slots || typeof slots !== 'object' || Array.isArray(slots)) return;
        if (!canEditChar(socket, charType, password)) return;
        allData[charType].slots = slots;
        persist(socket);
        io.emit('update_data', allData);
    });

    // Таблица критов — общая на всю партию, поэтому править может только админ.
    on(socket, 'save_crit_table', ({ critTable, password }) => {
        if (!requireAdmin(socket, password)) return;
        allData.critTable = normCritTable(critTable);
        persist(socket, 'save_crit_table');
        io.emit('update_data', allData);
    });

    // Бросок из ленты Roll20 → +1 в таблицу критов (только администратор).
    // kind: 'atk' — атака, 'chk' — проверка; столбец выбирается по тому, 20 это или 1.
    on(socket, 'roll20_to_crit', ({ rollId, charId, kind, password }) => {
        if (!requireAdmin(socket, password)) return;
        const roll = allData.roll20.rolls.find(r => r.id === rollId);
        if (!roll) {
            socket.emit('server_error', 'Бросок не найден в ленте Roll20 — обновите страницу.');
            return;
        }
        if (roll.crit !== 'success' && roll.crit !== 'fail') {
            socket.emit('server_error', 'В этом броске нет крита (20 или 1) — записывать нечего.');
            return;
        }
        if (roll.recorded) {
            socket.emit('server_error', 'Этот бросок уже записан в таблицу критов.');
            return;
        }
        if (kind !== 'atk' && kind !== 'chk') return;
        const ch = allData.critTable.characters.find(c => c.id === charId);
        if (!ch) {
            socket.emit('server_error', 'Персонаж не найден в таблице критов.');
            return;
        }
        const field = (roll.crit === 'success' ? 'c20' : 'c1') + kind;
        ch[field] = Math.min(999999, (Number(ch[field]) || 0) + 1);
        roll.recorded = { charId: ch.id, charName: ch.name, field, at: new Date().toISOString() };
        logActivity(socket, password, 'записал(а) крит из Roll20 в таблицу: ' + ch.name + ' — '
            + (roll.crit === 'success' ? '20' : '1') + (kind === 'atk' ? ', атака' : ', проверка'));
        persist(socket, 'roll20_to_crit');
        io.emit('update_data', allData);
    });

    // Лента бросков Roll20: очистить может только администратор (сам приём — по REST выше).
    on(socket, 'clear_roll20_rolls', ({ password }) => {
        if (!requireAdmin(socket, password)) return;
        allData.roll20.rolls = [];   // очередь хода и анкеты не трогаем
        persist(socket, 'clear_roll20_rolls');
        io.emit('update_data', allData);
        logActivity(socket, password, 'очистил(а) ленту бросков Roll20');
    });

    on(socket, 'update_arcana', ({ charType, arcana, password }) => {
        if (!isCharType(charType) || !arcana || typeof arcana !== 'object' || Array.isArray(arcana)) return;
        if (!canEditChar(socket, charType, password)) return;
        allData[charType].arcana = arcana;
        persist(socket);
        io.emit('update_data', allData);
    });

    on(socket, 'update_sorcery_points', ({ charType, points, password }) => {
        if (!isCharType(charType)) return;
        if (!canEditChar(socket, charType, password)) return;
        allData[charType].sorceryPoints = Number(points) || 0;
        persist(socket);
        io.emit('update_data', allData);
    });

    on(socket, 'save_spell', ({ charType, index, spellData, password }) => {
        if (!requireAdmin(socket, password)) return;
        if (!isCharType(charType)) return;
        if (!spellData || typeof spellData !== 'object') {
            socket.emit('server_error', 'Пустые данные заклинания.');
            return;
        }
        const name = typeof spellData.name === 'string' ? spellData.name.trim() : '';
        if (!name) {
            socket.emit('server_error', 'У заклинания должно быть название.');
            return;
        }
        spellData.name = name;

        const spells = allData[charType].spells;
        const hasIndex = Number.isInteger(index) && index >= 0 && index < spells.length;

        if (hasIndex) {
            const oldSpell = spells[index];
            spellData.prepared = spellData.prepared || oldSpell.prepared;
            spellData.mat_status = spellData.mat_status || oldSpell.mat_status;
            // Форма редактирования звёздочку не знает — не теряем её при правке.
            if (spellData.favorite === undefined) spellData.favorite = oldSpell.favorite;
            spells[index] = spellData;
        } else {
            const existingIndex = spells.findIndex(
                s => typeof s.name === 'string' && s.name.toLowerCase() === name.toLowerCase()
            );
            if (existingIndex !== -1) {
                spells[existingIndex] = spellData;
            } else {
                spells.push(spellData);
            }
        }

        logActivity(socket, password, 'сохранил(а) заклинание «' + name + '»');
        persist(socket, 'save_spell');
        io.emit('update_data', allData);
    });

    on(socket, 'delete_spell', ({ charType, index, password }) => {
        if (!requireAdmin(socket, password)) return;
        if (!validSpellIndex(charType, index)) return;
        const removedSpell = allData[charType].spells[index];
        allData[charType].spells.splice(index, 1);
        logActivity(socket, password, 'удалил(а) заклинание «' + ((removedSpell && removedSpell.name) || '') + '»');
        persist(socket, 'delete_spell');
        io.emit('update_data', allData);
    });

    on(socket, 'add_inventory_item', ({ charType, item, password }) => {
        if (!isCharType(charType) || !item || typeof item !== 'object') return;
        if (!canEditChar(socket, charType, password)) {
            socket.emit('server_error', 'Нет прав на изменение этого рюкзака.');
            return;
        }
        const normalized = normInventory([item])[0];
        if (!normalized) return;
        allData[charType].inventory.push(normalized);
        logActivity(socket, password, 'добавил(а) в рюкзак «' + normalized.name + '»');
        persist(socket, 'add_inventory_item');
        io.emit('update_data', allData);
    });

    on(socket, 'delete_inventory_item', ({ charType, index, id, password }) => {
        if (!isCharType(charType)) return;
        if (!canEditChar(socket, charType, password)) {
            socket.emit('server_error', 'Нет прав на изменение этого рюкзака.');
            return;
        }
        const list = allData[charType].inventory;
        let idx = -1;
        if (typeof id === 'string' && id) idx = list.findIndex(i => i.id === id);
        else if (Number.isInteger(index) && list[index]) idx = index;
        if (idx === -1) return;
        const removedItem = list[idx];
        list.splice(idx, 1);
        logActivity(socket, password, 'убрал(а) из рюкзака «' + (removedItem.name || '') + '»');
        persist(socket, 'delete_inventory_item');
        io.emit('update_data', allData);
    });

    // ------------------------------------------------------------ заметки
    // Личные заметки персонажа: пишет только владелец (и админ).
    on(socket, 'save_note', ({ charType, id, title, body, password }) => {
        if (!isCharType(charType)) return;
        if (!canEditChar(socket, charType, password)) {
            socket.emit('server_error', 'Нет прав на изменение этих заметок.');
            return;
        }
        const notes = allData[charType].notes;
        const now = new Date().toISOString();
        const noteTitle = asText(title, 200).trim();
        const noteBody = asText(body, 20000);

        const existing = id ? notes.find(n => n.id === id) : null;
        if (existing) {
            existing.title = noteTitle || 'Без названия';
            existing.body = noteBody;
            existing.updatedAt = now;
            socket.emit('note_saved', { id: existing.id });
        } else {
            const note = {
                id: newId(),
                title: noteTitle || 'Без названия',
                body: noteBody,
                createdAt: now,
                updatedAt: now
            };
            notes.unshift(note);
            socket.emit('note_saved', { id: note.id, created: true });
            logActivity(socket, password, 'создал(а) заметку «' + note.title + '»');
        }
        persist(socket);
        io.emit('update_data', allData);
    });

    on(socket, 'delete_note', ({ charType, id, password }) => {
        if (!isCharType(charType) || !id) return;
        if (!canEditChar(socket, charType, password)) {
            socket.emit('server_error', 'Нет прав на изменение этих заметок.');
            return;
        }
        const notes = allData[charType].notes;
        const idx = notes.findIndex(n => n.id === id);
        if (idx === -1) return;
        const removedNote = notes[idx];
        notes.splice(idx, 1);
        logActivity(socket, password, 'удалил(а) заметку «' + (removedNote.title || 'Без названия') + '»');
        persist(socket);
        io.emit('update_data', allData);
    });

    // ------------------------------------------------------------ карта мира
    on(socket, 'add_map_pin', ({ pin, password }) => {
        if (!requireAdmin(socket, password)) return;
        if (!pin || typeof pin !== 'object') return;
        const title = asText(pin.title, 120).trim();
        if (!title) {
            socket.emit('server_error', 'У точки на карте должно быть название.');
            return;
        }
        allData.mapPins.push({
            id: newId(),
            x: Math.min(100, Math.max(0, Number(pin.x) || 0)),
            y: Math.min(100, Math.max(0, Number(pin.y) || 0)),
            title,
            type: asText(pin.type, 30) || 'место',
            description: asText(pin.description, 4000),
            createdAt: new Date().toISOString()
        });
        persist(socket, 'add_map_pin');
        io.emit('update_data', allData);
    });

    on(socket, 'update_map_pin', ({ id, pin, password }) => {
        if (!requireAdmin(socket, password)) return;
        const target = allData.mapPins.find(p => p.id === id);
        if (!target || !pin || typeof pin !== 'object') return;
        if (typeof pin.title === 'string' && pin.title.trim()) target.title = asText(pin.title, 120).trim();
        if (typeof pin.type === 'string') target.type = asText(pin.type, 30) || 'место';
        if (typeof pin.description === 'string') target.description = asText(pin.description, 4000);
        if (Number.isFinite(Number(pin.x))) target.x = Math.min(100, Math.max(0, Number(pin.x)));
        if (Number.isFinite(Number(pin.y))) target.y = Math.min(100, Math.max(0, Number(pin.y)));
        persist(socket, 'update_map_pin');
        io.emit('update_data', allData);
    });

    on(socket, 'delete_map_pin', ({ id, password }) => {
        if (!requireAdmin(socket, password)) return;
        const idx = allData.mapPins.findIndex(p => p.id === id);
        if (idx === -1) return;
        allData.mapPins.splice(idx, 1);
        persist(socket, 'delete_map_pin');
        io.emit('update_data', allData);
    });

    // ------------------------------------------------------------ кошелёк
    on(socket, 'set_identity', ({ password }) => {
        socket.identity = identify(password);
        socket.emit('identity', socket.identity);
    });

    on(socket, 'save_wallet', ({ charType, wallet, password }) => {
        if (!isCharType(charType)) return;
        if (!canEditChar(socket, charType, password)) {
            socket.emit('server_error', 'Нет прав на изменение этого кошелька.');
            return;
        }
        allData[charType].wallet = normWallet(wallet);
        logActivity(socket, password, 'обновил(а) кошелёк');
        persist(socket, 'save_wallet');
        io.emit('update_data', allData);
    });

    // Перевод золота другому персонажу. Право нужно только на свой кошелёк:
    // получатель — любой персонаж партии.
    on(socket, 'wallet_transfer', ({ from, to, amount, password }) => {
        if (!isCharType(from) || !isCharType(to) || from === to) return;
        if (!canEditChar(socket, from, password)) {
            socket.emit('server_error', 'Нет прав на перевод с этого кошелька.');
            return;
        }
        const gold = Math.trunc(Number(amount));
        if (!Number.isFinite(gold) || gold <= 0) {
            socket.emit('server_error', 'Сумма перевода должна быть больше нуля.');
            return;
        }
        const src = allData[from].wallet;
        const dst = allData[to].wallet;
        if (!Array.isArray(src.accounts) || !src.accounts.length) {
            socket.emit('server_error', 'У отправителя нет счёта, с которого переводить.');
            return;
        }
        // Хватает ли на счету по курсу: 10 мм = 1 см, 10 см = 1 зм, 10 зм = 1 пм.
        const needCopper = gold * 100;
        const acc = src.accounts.find(a => copperValue(a.balances) >= needCopper);
        if (!acc) {
            socket.emit('server_error', 'Недостаточно золота на счетах для перевода.');
            return;
        }
        if ((Number(acc.balances.gp) || 0) >= gold) {
            // Золотых хватает — остальные монеты не трогаем.
            acc.balances.gp = (Number(acc.balances.gp) || 0) - gold;
        } else {
            // Золотых мало, но с серебром и платиной по курсу набирается.
            acc.balances = coinsFromCopper(copperValue(acc.balances) - needCopper);
        }
        if (!Array.isArray(dst.accounts) || !dst.accounts.length) dst.accounts = emptyWallet().accounts;
        if (!dst.accounts[0].balances) dst.accounts[0].balances = emptyBalances();
        dst.accounts[0].balances.gp = (Number(dst.accounts[0].balances.gp) || 0) + gold;
        logActivity(socket, password, 'перевёл(а) ' + gold + ' зм → ' + (CHAR_TITLES[to] || to));
        persist(socket, 'wallet_transfer');
        io.emit('update_data', allData);
    });

    // ------------------------------------------------------------ рюкзак: количество
    on(socket, 'set_inventory_qty', ({ charType, id, qty, password }) => {
        if (!isCharType(charType)) return;
        if (!canEditChar(socket, charType, password)) {
            socket.emit('server_error', 'Нет прав на изменение этого рюкзака.');
            return;
        }
        const item = allData[charType].inventory.find(i => i.id === id);
        if (!item) return;
        item.qty = clampInt(qty, 0, 1000000, item.qty);
        persist(socket);
        io.emit('update_data', allData);
    });

    on(socket, 'update_inventory_item', ({ charType, id, item, password }) => {
        if (!isCharType(charType)) return;
        if (!canEditChar(socket, charType, password)) {
            socket.emit('server_error', 'Нет прав на изменение этого рюкзака.');
            return;
        }
        const target = allData[charType].inventory.find(i => i.id === id);
        if (!target || !item || typeof item !== 'object') return;
        if (typeof item.name === 'string') target.name = asText(item.name, 200).trim() || target.name;
        if (typeof item.unit === 'string') target.unit = asText(item.unit, 20).trim() || 'шт';
        if (typeof item.note === 'string') target.note = asText(item.note, 1000);
        if (item.category === 'backpack' || item.category === 'planned') target.category = item.category;
        if (item.qty !== undefined) target.qty = clampInt(item.qty, 0, 1000000, target.qty);
        persist(socket);
        io.emit('update_data', allData);
    });

    // ------------------------------------------------------------ мир: страны, города, здания, люди
    on(socket, 'save_world', ({ world, password }) => {
        if (!isAdminRequest(socket, password)) {
            socket.emit('server_error', 'Мир может менять только администратор.');
            return;
        }
        allData.world = normWorld(world);
        persist(socket, 'save_world');
        io.emit('update_data', allData);
    });

    socket.on('disconnect', () => {
        console.log('🔌 Пользователь отключён');
    });
});

process.on('uncaughtException', (e) => {
    console.error('💥 Необработанное исключение:', e);
});

function shutdown() {
    saveData();
    process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

// Порт занят — почти всегда это значит, что старый процесс не был остановлен.
// Молчаливый EADDRINUSE выглядит как «обновила, а ничего не изменилось», поэтому
// здесь он объясняется человеческим языком и с командой для остановки.
server.on('error', (e) => {
    if (e.code !== 'EADDRINUSE') {
        console.error('❌ Ошибка сервера:', e);
        process.exit(1);
    }
    console.error('');
    console.error('═'.repeat(64));
    console.error(`❌ ПОРТ ${PORT} УЖЕ ЗАНЯТ — новый сервер НЕ запустился.`);
    console.error('');
    console.error('   Старый процесс продолжает работать, и браузер разговаривает');
    console.error('   именно с ним. Поэтому обновления «не применяются».');
    console.error('');
    console.error('   Остановите его и запустите снова:');
    console.error('     Windows:      taskkill /F /IM node.exe');
    console.error('     macOS/Linux:  pkill -f server.js');
    console.error('   затем:  npm start');
    console.error('');
    console.error('   Кто держит порт:  node diagnose.js ' + PORT);
    console.error('═'.repeat(64));
    process.exit(1);
});

server.listen(PORT, () => {
    console.log(`🚀 Сервер запущен на порту ${PORT} (версия ${APP_VERSION})`);
    console.log(`   пароль администратора: ${process.env.ADMIN_PASSWORD ? 'из переменной ADMIN_PASSWORD' : 'по умолчанию (42)'}`);
    console.log(`   файл данных: ${DATA_FILE}`);
    console.log(`   файл: ${__filename}`);
    console.log(`   процесс: PID ${process.pid}`);
    console.log(`   диагностика: http://localhost:${PORT}/api/health`);
});
