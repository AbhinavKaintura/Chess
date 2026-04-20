const path = require('path');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');

const { RoomStore } = require('./roomStore');
const { createApiRouter } = require('./apiRoutes');
const { registerSocketHandlers } = require('./socketHandlers');

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const roomStore = new RoomStore();

app.use(express.json({ limit: '1mb' }));
app.use('/api', createApiRouter());
app.use(express.static(path.join(__dirname, '..', 'public')));

registerSocketHandlers(io, roomStore);

const PORT = Number.parseInt(process.env.PORT || '3001', 10);
server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running locally at http://localhost:${PORT}`);
});
