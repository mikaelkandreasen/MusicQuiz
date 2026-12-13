'use strict';
const path = require('node:path');
const env = process.env;
const root = path.resolve(__dirname, '..');
const version = require('../package.json').version;

module.exports = {
  version,
  root,
  port: Number(env.PORT) || 8080,
  dataDir: path.resolve(env.DATA_DIR || path.join(root, 'data')),
  bundledPacksDir: path.join(root, 'packs'),
  demoPacksDir: path.join(root, 'packs-demo'),
  publicDir: path.join(root, 'public'),
  docsDir: path.join(root, 'docs'),
  baseUrl: (env.BASE_URL || '').replace(/\/+$/, ''),
  trustProxy: env.TRUST_PROXY === '1',
  demo: env.MQ_DEMO === '1',
  contact: env.MQ_CONTACT || 'https://github.com/musicquiz/musicquiz',
  spotify: { id: env.SPOTIFY_CLIENT_ID || '', secret: env.SPOTIFY_CLIENT_SECRET || '' },
  secureCookies: env.INSECURE_COOKIES !== '1',
  langs: ['da', 'en', 'sv', 'de'],
  limits: { maxTeams: 8, minTurn: 20, maxTurn: 600, defaultTurn: 120 },
};
