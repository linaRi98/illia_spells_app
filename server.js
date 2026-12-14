const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const DATA_FILE = path.join(__dirname, 'data.json');

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '10mb' }));

let allData = {
    illia: { spells: [], inventory: [], slots: {}, sorceryPoints: 0 },
    sorcerer: { spells: [], inventory: [], slots: {}, sorceryPoints: 0 }
};

function loadData() {
    if (fs.existsSync(DATA_FILE)) {
        try {
            const rawData = fs.readFileSync(DATA_FILE, 'utf8');
            const parsed = JSON.parse(rawData);
            if (parsed && typeof parsed === 'object') {
                allData = parsed;
                if (!allData.illia.slots) allData.illia.slots = {};
                if (!allData.illia.sorceryPoints) allData.illia.sorceryPoints = 0;
                if (!allData.sorcerer.slots) allData.sorcerer.slots = {};
                if (!allData.sorcerer.sorceryPoints) allData.sorcerer.sorceryPoints = 0;
                console.log('📦 Данные успешно загружены из data.json');
            }
        } catch (e) {
            console.error('⚠️ Ошибка чтения data.json:', e);
        }
    } else {
        saveData();
        console.log('✨ Создан новый файл data.json');
    }
}

function saveData() {
    try {
        fs.writeFileSync(DATA_FILE, JSON.stringify(allData, null, 2), 'utf8');
    } catch (e) {
        console.error('❌ Ошибка сохранения data.json:', e);
    }
}

loadData();

app.get('/api/export-data', (req, res) => {
    res.download(DATA_FILE, 'data.json');
});

app.post('/api/import-data', (req, res) => {
    try {
        const newData = req.body;
        if (newData && newData.illia && newData.sorcerer) {
            allData = newData;
            saveData();
            io.emit('update_data', allData);
            res.json({ success: true, message: 'Данные успешно импортированы!' });
        } else {
            res.status(400).json({ success: false, message: 'Неверный формат данных!' });
        }
    } catch (e) {
        res.status(500).json({ success: false, message: e.message });
    }
});

io.on('connection', (socket) => {
    console.log('✨ Пользователь подключен');
    socket.emit('init_data', allData);

    socket.on('toggle_prepared', ({ charType, index }) => {
        if (allData[charType] && allData[charType].spells[index]) {
            const current = allData[charType].spells[index].prepared;
            allData[charType].spells[index].prepared = current === 'Да' ? 'Нет' : 'Да';
            saveData();
            io.emit('update_data', allData);
        }
    });

    socket.on('update_mat_status', ({ charType, index, status }) => {
        if (allData[charType] && allData[charType].spells[index]) {
            allData[charType].spells[index].mat_status = status;
            saveData();
            io.emit('update_data', allData);
        }
    });

    socket.on('update_material_owned', ({ charType, index, materialOwned }) => {
        if (allData[charType] && allData[charType].spells[index]) {
            allData[charType].spells[index].material_owned = materialOwned;
            saveData();
            io.emit('update_data', allData);
        }
    });

    socket.on('update_slots', ({ charType, slots }) => {
        if (allData[charType]) {
            allData[charType].slots = slots;
            saveData();
            io.emit('update_data', allData);
        }
    });

    socket.on('update_sorcery_points', ({ charType, points }) => {
        if (allData[charType]) {
            allData[charType].sorceryPoints = points;
            saveData();
            io.emit('update_data', allData);
        }
    });

    socket.on('save_spell', ({ charType, index, spellData, password }) => {
        if (password !== '42') {
            socket.emit('auth_error', 'Неверный пароль администратора!');
            return;
        }

        if (!allData[charType]) return;

        if (index !== null && index !== undefined && index !== '' && allData[charType].spells[index]) {
            const oldSpell = allData[charType].spells[index];
            spellData.prepared = spellData.prepared || oldSpell.prepared;
            spellData.mat_status = spellData.mat_status || oldSpell.mat_status;
            allData[charType].spells[index] = spellData;
        } else {
            const existingIndex = allData[charType].spells.findIndex(s => s.name.toLowerCase() === spellData.name.toLowerCase());
            if (existingIndex !== -1) {
                allData[charType].spells[existingIndex] = spellData;
            } else {
                allData[charType].spells.push(spellData);
            }
        }

        saveData();
        io.emit('update_data', allData);
    });

    socket.on('delete_spell', ({ charType, index, password }) => {
        if (password !== '42') {
            socket.emit('auth_error', 'Неверный пароль администратора!');
            return;
        }

        if (allData[charType] && allData[charType].spells[index]) {
            allData[charType].spells.splice(index, 1);
            saveData();
            io.emit('update_data', allData);
        }
    });

    socket.on('add_inventory_item', ({ charType, item }) => {
        if (allData[charType]) {
            allData[charType].inventory.push(item);
            saveData();
            io.emit('update_data', allData);
        }
    });

    socket.on('delete_inventory_item', ({ charType, index }) => {
        if (allData[charType] && allData[charType].inventory[index]) {
            allData[charType].inventory.splice(index, 1);
            saveData();
            io.emit('update_data', allData);
        }
    });

    socket.on('disconnect', () => {
        console.log('🔌 Пользователь отключен');
    });
});

server.listen(PORT, () => {
    console.log(`🚀 Сервер запущен на порту ${PORT}`);
});
