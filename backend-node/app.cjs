const express = require('express');
const { join } = require('node:path');
const { query } = require('./db.cjs');
const { authRoutes, authentication } = require('./auth.cjs');
const { recordRoutes } = require('./records.cjs');
const { transferRoutes } = require('./transfers.cjs');
const { depositRoutes } = require('./deposits.cjs');

const required = ['DB_NAME', 'DB_USER', 'DB_PASSWORD', 'JWT_SECRET', 'PUBLIC_URL', 'SMTP_HOST', 'SMTP_FROM'];
const missing = required.filter(name => !process.env[name]);
const secret = Buffer.from(process.env.JWT_SECRET || '', 'base64');
const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));
app.use('/api', (request, response, next) => {
  const origin = request.get('Origin');
  const allowed = ['https://localhost', 'http://localhost', 'capacitor://localhost'];
  if (allowed.includes(origin)) {
    response.vary('Origin');
    response.set('Access-Control-Allow-Origin', origin)
      .set('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
      .set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    if (request.method === 'OPTIONS') return response.sendStatus(204);
  }
  response.set('X-Content-Type-Options', 'nosniff');
  next();
});
if (missing.length || secret.length < 32) {
  console.error('API configuration is incomplete', missing.join(', ') || 'invalid JWT_SECRET');
  app.use('/api', (_request, response) => response.status(503).json({ message: 'Service unavailable' }));
} else {
  app.get('/api/health', async (_request, response) => {
    await query('SELECT 1 FROM users LIMIT 1');
    response.json({ status: 'UP' });
  });
  app.use('/api/auth', authRoutes(secret));
  app.use('/api', authentication(secret), recordRoutes(), transferRoutes(), depositRoutes(),
    (_request, response) => response.status(404).json({ message: 'Not found' }));
}
const frontend = join(__dirname, '../frontend/dist/saldo/browser');
app.use(express.static(frontend, { index: false }));
app.get('/{*path}', (_request, response) => response.sendFile(join(frontend, 'index.html')));
app.use((error, _request, response, next) => {
  if (response.headersSent) return next(error);
  const status = error.code === 'ER_DUP_ENTRY' ? 409
    : error.code === 'LIMIT_FILE_SIZE' ? 413
    : error.name === 'MulterError' ? 400 : error.status || 500;
  if (status >= 500) console.error('Request failed', error.code || error.name);
  const message = status === 409 ? 'Already exists' : status === 500 ? 'Internal server error' : error.message;
  response.status(status).json({ status, message });
});

app.listen(Number(process.env.PORT || 8080));
