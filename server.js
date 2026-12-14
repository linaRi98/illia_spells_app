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

const ILLIA_FILE = path.join(__dirname, 'spells_illia.json');
const SORCERER_FILE = path.join(__dirname, 'spells_sorcerer.json');

let illiaSpells = [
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
];

let sorcererSpells = [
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
];

if (fs.existsSync(ILLIA_FILE)) {
    try { illiaSpells = JSON.parse(fs.readFileSync(ILLIA_FILE, 'utf8')); } catch(e) {}
}
if (fs.existsSync(SORCERER_FILE)) {
    try { sorcererSpells = JSON.parse(fs.readFileSync(SORCERER_FILE, 'utf8')); } catch(e) {}
}

function saveData(charType) {
    if (charType === 'illia') {
        fs.writeFileSync(ILLIA_FILE, JSON.stringify(illiaSpells, null, 2), 'utf8');
    } else {
        fs.writeFileSync(SORCERER_FILE, JSON.stringify(sorcererSpells, null, 2), 'utf8');
    }
}

io.on('connection', (socket) => {
    console.log('Client connected:', socket.id);
    
    socket.emit('init_data', { illia: illiaSpells, sorcerer: sorcererSpells });

    socket.on('toggle_prepared', ({ charType, index }) => {
        const list = charType === 'illia' ? illiaSpells : sorcererSpells;
        if (list[index]) {
            list[index].prepared = list[index].prepared === 'Да' ? 'Нет' : 'Да';
            saveData(charType);
            io.emit('update_data', { illia: illiaSpells, sorcerer: sorcererSpells });
        }
    });

    socket.on('update_mat_status', ({ charType, index, status }) => {
        const list = charType === 'illia' ? illiaSpells : sorcererSpells;
        if (list[index]) {
            list[index].mat_status = status;
            saveData(charType);
            io.emit('update_data', { illia: illiaSpells, sorcerer: sorcererSpells });
        }
    });

    socket.on('save_spell', ({ charType, index, spellData, password }) => {
        if (password !== '42') {
            socket.emit('auth_error', 'Неверный пароль администратора!');
            return;
        }
        const list = charType === 'illia' ? illiaSpells : sorcererSpells;
        if (index !== null && index !== undefined && list[index]) {
            list[index] = spellData;
        } else {
            list.push(spellData);
        }
        saveData(charType);
        io.emit('update_data', { illia: illiaSpells, sorcerer: sorcererSpells });
    });

    socket.on('delete_spell', ({ charType, index, password }) => {
        if (password !== '42') return;
        const list = charType === 'illia' ? illiaSpells : sorcererSpells;
        if (list[index]) {
            list.splice(index, 1);
            saveData(charType);
            io.emit('update_data', { illia: illiaSpells, sorcerer: sorcererSpells });
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
