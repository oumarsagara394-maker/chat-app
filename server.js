const express = require('express');
const http = require('http');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { Server } = require('socket.io');
const { MongoClient } = require('mongodb');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 5e6 });
app.use(express.static('public'));

let users = null;
let messages = null;
const memUsers = new Map();
const memMessages = [];

async function initDb() {
  if (!process.env.MONGODB_URI) {
    console.log('Pas de base de donnees : tout est en memoire');
    return;
  }
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  const db = client.db('chat');
  users = db.collection('users');
  messages = db.collection('messages');
  await users.createIndex({ key: 1 }, { unique: true });
  await messages.createIndex({ time: 1 });
  console.log('Base de donnees connectee');
}

async function getUser(key) {
  return users ? users.findOne({ key: key }) : memUsers.get(key);
}
async function addUser(u) {
  if (users) await users.insertOne({ ...u });
  else memUsers.set(u.key, u);
}
async function setToken(key, token) {
  if (users) await users.updateOne({ key: key }, { $set: { token: token } });
  else memUsers.get(key).token = token;
}
async function getByToken(token) {
  if (typeof token !== 'string' || token.length < 10) return null;
  if (users) return users.findOne({ token: token });
  for (const u of memUsers.values()) if (u.token === token) return u;
  return null;
}
async function addMessage(m) {
  if (messages) await messages.insertOne({ ...m });
  else {
    memMessages.push(m);
    if (memMessages.length > 100) memMessages.shift();
  }
}
async function lastMessages() {
  if (messages) {
    const list = await messages.find({}, { projection: { _id: 0 } }).sort({ time: -1 }).limit(50).toArray();
    return list.reverse();
  }
  return memMessages.slice(-50);
}

async function entrer(socket, user, cb) {
  if (!user.token) {
    user.token = crypto.randomBytes(24).toString('hex');
    await setToken(user.key, user.token);
  }
  socket.data.name = user.name;
  socket.join('chat');
  cb({ ok: true, name: user.name, token: user.token, history: await lastMessages() });
}

const clean = (s) => (typeof s === 'string' ? s.trim() : '');

io.on('connection', (socket) => {
  socket.on('register', async (d, cb) => {
    try {
      const name = clean(d && d.name);
      const password = d && typeof d.password === 'string' ? d.password : '';
      if (name.length < 2 || name.length > 20) return cb({ ok: false, error: 'Le nom doit avoir 2 a 20 caracteres.' });
      if (password.length < 4) return cb({ ok: false, error: 'Mot de passe : 4 caracteres minimum.' });
      const key = name.toLowerCase();
      if (await getUser(key)) return cb({ ok: false, error: 'Ce nom existe deja.' });
      const user = { key: key, name: name, hash: await bcrypt.hash(password, 10) };
      await addUser(user);
      await entrer(socket, user, cb);
    } catch (e) {
      cb({ ok: false, error: 'Erreur du serveur.' });
    }
  });

  socket.on('login', async (d, cb) => {
    try {
      const user = await getUser(clean(d && d.name).toLowerCase());
      const password = d && typeof d.password === 'string' ? d.password : '';
      if (!user || !(await bcrypt.compare(password, user.hash))) {
        return cb({ ok: false, error: 'Nom ou mot de passe incorrect.' });
      }
      await entrer(socket, user, cb);
    } catch (e) {
      cb({ ok: false, error: 'Erreur du serveur.' });
    }
  });

  socket.on('resume', async (token, cb) => {
    try {
      const user = await getByToken(token);
      if (!user) return cb({ ok: false });
      await entrer(socket, user, cb);
    } catch (e) {
      cb({ ok: false });
    }
  });

  socket.on('message', async (d) => {
    try {
      const name = socket.data.name;
      if (!name || !d) return;
      const m = { name: name, time: Date.now() };
      if (typeof d.text === 'string' && d.text.trim()) m.text = d.text.trim().slice(0, 1000);
      if (typeof d.image === 'string' && d.image.startsWith('data:image/jpeg;base64,') && d.image.length < 1500000) m.image = d.image;
      if (!m.text && !m.image) return;
      await addMessage(m);
      io.to('chat').emit('message', m);
    } catch (e) {}
  });
});

const PORT = process.env.PORT || 3000;
initDb()
  .catch((e) => console.log('Base de donnees indisponible :', e.message))
  .then(() => server.listen(PORT, () => console.log('Serveur sur le port ' + PORT)));
