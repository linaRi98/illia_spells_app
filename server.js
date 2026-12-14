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

let allData = {
    illia: { spells: [], inventory: [] },
    sorcerer: { spells: [], inventory: [] }
};

function loadData() {
    if (fs.existsSync(DATA_FILE)) {
        try {
            const rawData = fs.readFileSync(DATA_FILE, 'utf8');
            const savedData = JSON.parse(rawData);
            
            // Интеллектуальное слияние: сохраняем пользовательские изменения и новые заклинания
            ['illia', 'sorcerer'].forEach(char => {
                if (savedData[char]) {
                    allData[char].inventory = savedData[char].inventory || [];
                    if (savedData[char].spells) {
                        allData[char].spells = savedData[char].spells;
                    }
                }
            });
            console.log('📦 Данные успешно загружены и синхронизированы из data.json');
        } catch (e) {
            console.error('⚠️ Ошибка чтения data.json:', e);
        }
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

    socket.on('save_spell', ({ charType, index, spellData, password }) => {
        if (password !== '42') {
            socket.emit('auth_error', 'Неверный пароль администратора!');
            return;
        }

        if (!allData[charType]) return;

        if (index !== null && index !== undefined && allData[charType].spells[index]) {
            const oldSpell = allData[charType].spells[index];
            spellData.prepared = spellData.prepared || oldSpell.prepared;
            spellData.mat_status = spellData.mat_status || oldSpell.mat_status;
            allData[charType].spells[index] = spellData;
        } else {
            // Проверяем по названию, чтобы не дублировать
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

    // Каждый игрок может свободно управлять своим рюкзаком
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
