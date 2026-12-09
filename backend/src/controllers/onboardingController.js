'use strict';

const svc = require('../services/onboarding.service');

const handler = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

const getOnboarding = handler(async (req, res) => {
  res.json({ data: await svc.getState(req.user.id) });
});

const saveAnswers = handler(async (req, res) => {
  res.json({ data: await svc.saveAnswers(req.user.id, req.body) });
});

const generateFollowups = handler(async (req, res) => {
  res.json({ data: { followups: await svc.generateFollowups(req.user.id) } });
});

const saveFollowupAnswers = handler(async (req, res) => {
  res.json({ data: { followups: await svc.saveFollowupAnswers(req.user.id, req.body.answers) } });
});

const complete = handler(async (req, res) => {
  res.json({ data: await svc.complete(req.user.id) });
});

module.exports = { getOnboarding, saveAnswers, generateFollowups, saveFollowupAnswers, complete };
