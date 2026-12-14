const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json());

const ILLIA_FILE = path.join(__dirname, 'data_illia.json');
const SORCERER_FILE = path.join(__dirname, 'data_sorcerer.json');

// Дефолтные данные, если файлов еще нет
const defaultIllia = {
  spells: [
    {
      "circle": "Заговор",
      "name": "Священное пламя",
      "effect": "Эффект: указываете на видимое в пределах дистанции существо, и на него ниспадает столб мерцающего божественного света.",
      "prepared": "Да",
      "time_exact": "1 действие",
      "distance": "60 футов",
      "duration": "Мгновенная",
      "components": { "v": true, "s": true, "m": false },
      "material": "нет",
      "material_cost": 0,
      "mat_status": "none",
      "concentration": "Не требуется",
      "ritual": "Не ритуал",
      "school": "Воплощение",
      "url": "https://dnd.su/spells/311-sacred-flame/"
    },
    {
      "circle": "3 круг",
      "name": "Возрождение (Revivify)",
      "effect": "Эффект: Вы возвращаете к жизни существа, которое умерло не более 1 минуты назад.",
      "prepared": "Да",
      "time_exact": "1 час",
      "distance": "Касание",
      "duration": "Мгновенная",
      "components": { "v": true, "s": true, "m": true },
      "material": "алмазы стоимостью не менее 500 зм",
      "material_cost": 500,
      "mat_status": "planned",
      "concentration": "Не требуется",
      "ritual": "Не ритуал",
      "school": "Воссоздание",
      "url": "https://dnd.su/spells/revivify/"
    }
  ],
  inventory: [
    { "name": "Целительные зелья (3 шт)", "category": "backpack", "note": "Восстанавливают 2к4+2 хитов" },
    { "name": "Алмазы для Возрождения (500 зм)", "category": "planned", "note": "Нужно докупить в городе" }
  ]
};

const defaultSorcerer = {
  spells: [
    {
      "circle": "Заговор",
      "name": "Огненный снаряд",
      "effect": "Эффект: Вы запускаете в цель сгусток огня.",
      "prepared": "Да",
      "time_exact": "1 действие",
      "distance": "120 футов",
      "duration": "Мгновенная",
      "components": { "v": true, "s": true, "m": false },
      "material": "нет",
      "material_cost": 0,
      "mat_status": "none",
      "concentration": "Не требуется",
      "ritual": "Не ритуал",
      "school": "Воплощение",
      "url": "https://dnd.su/spells/fire-bolt/"
    }
  ],
  inventory: [
    { "name": "Магическая фокусница (посох)", "category": "backpack", "note": "Основное оружие" },
    { "name": "Компонент для Огненного шара (серная кислота)", "category": "planned", "note": "Для 3 круга" }
  ]
};

// [ИЗМЕНЕНИЕ: гарантированное создание файлов при старте, если они отсутствуют]
if (!fs.existsSync(ILLIA_FILE)) {
    fs.writeFileSync(ILLIA_FILE, JSON.stringify(defaultIllia, null, 2), 'utf8');
}
if (!fs.existsSync(SORCERER_FILE)) {
    fs.writeFileSync(SORCERER_FILE, JSON.stringify(defaultSorcerer, null, 2), 'utf8');
}

let illiaData = JSON.parse(fs.readFileSync(ILLIA_FILE, 'utf8'));
let sorcererData = JSON.parse(fs.readFileSync(SORCERER_FILE, 'utf8'));

function saveData(charType) {
    if (charType === 'illia') {
        fs.writeFileSync(ILLIA_FILE, JSON.stringify(illiaData, null, 2), 'utf8');
    } else {
        fs.writeFileSync(SORCERER_FILE, JSON.stringify(sorcererData, null, 2), 'utf8');
    }
}

io.on('connection', (socket) => {
    socket.emit('init_data', { illia: illiaData, sorcerer: sorcererData });

    socket.on('toggle_prepared', ({ charType, index }) => {
        const data = charType === 'illia' ? illiaData : sorcererData;
        if (data && data.spells && data.spells[index]) {
            data.spells[index].prepared = data.spells[index].prepared === 'Да' ? 'Нет' : 'Да';
            saveData(charType);
            io.emit('update_data', { illia: illiaData, sorcerer: sorcererData });
        }
    });

    socket.on('update_mat_status', ({ charType, index, status }) => {
        const data = charType === 'illia' ? illiaData : sorcererData;
        if (data && data.spells && data.spells[index]) {
            data.spells[index].mat_status = status;
            saveData(charType);
            io.emit('update_data', { illia: illiaData, sorcerer: sorcererData });
        }
    });

    socket.on('save_spell', ({ charType, index, spellData, password }) => {
        if (password !== '42') {
            socket.emit('auth_error', 'Неверный пароль администратора!');
            return;
        }
        const data = charType === 'illia' ? illiaData : sorcererData;
        if (index !== null && index !== undefined && data.spells[index]) {
            data.spells[index] = spellData;
        } else {
            data.spells.push(spellData);
        }
        saveData(charType);
        io.emit('update_data', { illia: illiaData, sorcerer: sorcererData });
    });

    socket.on('delete_spell', ({ charType, index, password }) => {
        if (password !== '42') return;
        const data = charType === 'illia' ? illiaData : sorcererData;
        if (data.spells[index]) {
            data.spells.splice(index, 1);
            saveData(charType);
            io.emit('update_data', { illia: illiaData, sorcerer: sorcererData });
        }
    });

    socket.on('add_inventory_item', ({ charType, item, password }) => {
        if (password !== '42') return;
        const data = charType === 'illia' ? illiaData : sorcererData;
        data.inventory.push(item);
        saveData(charType);
        io.emit('update_data', { illia: illiaData, sorcerer: sorcererData });
    });

    socket.on('delete_inventory_item', ({ charType, index, password }) => {
        if (password !== '42') return;
        const data = charType === 'illia' ? illiaData : sorcererData;
        if (data.inventory[index]) {
            data.inventory.splice(index, 1);
            saveData(charType);
            io.emit('update_data', { illia: illiaData, sorcerer: sorcererData });
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
