'use strict';
const path = require('path');
const express = require('express');
const db = require('./db');
const api = require('./routes/api');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use('/api/sme/documents', express.json({ limit: '12mb' }));
  app.use('/api/anchor/erp', express.json({ limit: '3mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });
  app.use('/api', api);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.get(/^\/(?!api).*/, (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'index.html')));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Internal server error' : err.message, details: err.details });
  });
  return app;
}

if (require.main === module) {
  const file = process.env.RASEED_DB || path.join(__dirname, '..', 'data', 'raseed.db');
  db.open(file);
  if (!db.one('SELECT COUNT(*) AS n FROM banks').n) {
    console.log('Empty database – loading demo data…');
    require('./seed').seed();
  }
  const port = Number(process.env.PORT) || 3000;
  createApp().listen(port, () => console.log(`Raseed SME Lending running on http://localhost:${port}`));
}

module.exports = { createApp };
