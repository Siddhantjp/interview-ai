'use strict';

const config = require('../config/env');
const logger = require('../lib/logger');
const { pool } = require('../db/postgres');
const { runAsSystem } = require('../db/rls');
const mailer = require('../services/mailer');
const { createReminders } = require('./service');

module.exports = createReminders({ db: pool, send: mailer.send, baseUrl: config.appBaseUrl, runAsSystem, log: logger });
