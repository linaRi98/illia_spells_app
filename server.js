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

// Статические файлы из папки public
app.use(express.static(path.join(__dirname, 'public')));

// Начальные данные по умолчанию (если файла еще нет)
let allData = {
    illia: { spells: [], inventory: [] },
    sorcerer: { spells: [], inventory: [] }
};

// Функция загрузки данных с диска
function loadData() {
    if (fs.existsSync(DATA_FILE)) {
        try {
            const rawData = fs.readFileSync(DATA_FILE, 'utf8');
            allData = JSON.parse(rawData);
            console.log('📦 Данные успешно загружены из файла data.json');
        } catch (e) {
            console.error('⚠️ Ошибка чтения data.json, используются дефолтные данные:', e);
        }
    } else {
        console.log('ℹ️ Файл data.json не найден, создаем новый при первом сохранении.');
    }
}

// Функция сохранения данных на диск
function saveData() {
    try {
        fs.writeFileSync(DATA_FILE, JSON.stringify(allData, null, 2), 'utf8');
        console.log('💾 Данные успешно сохранены на диск.');
    } catch (e) {
        console.error('❌ Ошибка сохранения data.json:', e);
    }
}

// Загружаем данные при старте сервера
loadData();

// Обработка подключений Socket.IO
io.on('connection', (socket) => {
    console.log('✨ Пользователь подключен');

    // Отправляем текущие данные при подключении
    socket.emit('init_data', allData);

    // Переключение статуса подготовки (Жрец)
    socket.on('toggle_prepared', ({ charType, index }) => {
        if (allData[charType] && allData[charType].spells[index]) {
            const current = allData[charType].spells[index].prepared;
            allData[charType].spells[index].prepared = current === 'Да' ? 'Нет' : 'Да';
            saveData();
            io.emit('update_data', allData);
        }
    });

    // Изменение статуса материального компонента
    socket.on('update_mat_status', ({ charType, index, status }) => {
        if (allData[charType] && allData[charType].spells[index]) {
            allData[charType].spells[index].mat_status = status;
            saveData();
            io.emit('update_data', allData);
        }
    });

    // Добавление / Редактирование заклинания (требует пароль администратора)
    socket.on('save_spell', ({ charType, index, spellData, password }) => {
        if (password !== '42') {
            socket.emit('auth_error', 'Неверный пароль администратора!');
            return;
        }

        if (!allData[charType]) return;

        if (index !== null && index !== undefined && allData[charType].spells[index]) {
            // Редактирование существующего (сохраняем старый статус подготовки/компонентов если не переданы)
            const oldSpell = allData[charType].spells[index];
            spellData.prepared = spellData.prepared || oldSpell.prepared;
            spellData.mat_status = spellData.mat_status || oldSpell.mat_status;
            allData[charType].spells[index] = spellData;
        } else {
            // Добавление нового
            allData[charType].spells.push(spellData);
        }

        saveData();
        io.emit('update_data', allData);
    });

    // Удаление заклинания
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

    // Добавление предмета в рюкзак
    socket.on('add_inventory_item', ({ charType, item, password }) => {
        if (password !== '42') {
            socket.emit('auth_error', 'Неверный пароль администратора!');
            return;
        }
        if (allData[charType]) {
            allData[charType].inventory.push(item);
            saveData();
            io.emit('update_data', allData);
        }
    });

    // Удаление предмета из рюкзака
    socket.on('delete_inventory_item', ({ charType, index, password }) => {
        if (password !== '42') {
            socket.emit('auth_error', 'Неверный пароль администратора!');
            return;
        }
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
