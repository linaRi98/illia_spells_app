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

const DATA_FILE = path.join(__dirname, 'spells_data.json');

let spellsData = [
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
    "effect": "Эффект: Вы возвращаете к жизни существа, которое умерло не более 1 минуты назад. Существо возвращается к жизни с 1 хитом.",
    "prepared": "Да",
    "time_exact": "1 час",
    "distance": "Касание",
    "duration": "Мгновенная",
    "components": { "v": true, "s": true, "m": true },
    "material": "алмазы стоимостью не менее 500 зм, которые расходуются заклинанием",
    "material_cost": 500,
    "mat_status": "planned",
    "concentration": "Не требуется",
    "ritual": "Не ритуал",
    "school": "Воссоздание",
    "url": "https://dnd.su/spells/revivify/"
  },
  {
    "circle": "3 круг",
    "name": "Духовные стражи",
    "effect": "Эффект: Вы призываете вокруг себя парящих духов, защищающих вас. Враги рядом получают урон.",
    "prepared": "Да",
    "time_exact": "1 действие",
    "distance": "На себя (15-футовый радиус)",
    "duration": "Концентрация, до 10 мин.",
    "components": { "v": true, "s": true, "m": true },
    "material": "священный символ",
    "material_cost": 0,
    "mat_status": "none",
    "concentration": "Требуется",
    "ritual": "Не ритуал",
    "school": "Вызов",
    "url": "https://dnd.su/spells/172-spirit-guardians/"
  }
];

if (fs.existsSync(DATA_FILE)) {
    try {
        const content = fs.readFileSync(DATA_FILE, 'utf8');
        spellsData = JSON.parse(content);
    } catch(e) {
        console.error("Error reading data file:", e);
    }
}

function saveData() {
    fs.writeFileSync(DATA_FILE, JSON.stringify(spellsData, null, 2), 'utf8');
}

io.on('connection', (socket) => {
    console.log('Client connected:', socket.id);
    socket.emit('init_spells', spellsData);

    socket.on('toggle_prepared', (index) => {
        if (spellsData[index]) {
            spellsData[index].prepared = spellsData[index].prepared === 'Да' ? 'Нет' : 'Да';
            saveData();
            io.emit('update_spells', spellsData);
        }
    });

    socket.on('update_mat_status', ({ index, status }) => {
        if (spellsData[index]) {
            spellsData[index].mat_status = status;
            saveData();
            io.emit('update_spells', spellsData);
        }
    });

    socket.on('save_spell', ({ index, spellData, password }) => {
        if (password !== '42') {
            socket.emit('auth_error', 'Неверный пароль администратора!');
            return;
        }
        if (index !== null && index !== undefined && spellsData[index]) {
            spellsData[index] = spellData;
        } else {
            spellsData.push(spellData);
        }
        saveData();
        io.emit('update_spells', spellsData);
    });

    socket.on('delete_spell', ({ index, password }) => {
        if (password !== '42') {
            return;
        }
        if (spellsData[index]) {
            spellsData.splice(index, 1);
            saveData();
            io.emit('update_spells', spellsData);
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
