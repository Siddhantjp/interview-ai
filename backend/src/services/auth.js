'use strict';

// Wired singleton of the auth service (real DB, mailer, security helpers).
const config = require('../config/env');
const logger = require('../lib/logger');
const users = require('../models/user');
const security = require('../lib/security');
const mailer = require('./mailer');
const { createAuthService } = require('./auth.service');

module.exports = createAuthService({ users, mailer, security, config: config.auth, log: logger });
