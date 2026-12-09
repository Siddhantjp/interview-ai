'use strict';

const repo = require('../models/share');
const { runAsSystem } = require('../db/rls');
const { createSharingService } = require('./service');

module.exports = createSharingService({ repo, runAsSystem });
