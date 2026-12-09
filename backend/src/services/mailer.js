'use strict';

const config = require('../config/env');
const logger = require('../lib/logger');

let transport;

function getTransport() {
  if (transport) return transport;
  if (config.mail.smtpUrl) {
    transport = require('nodemailer').createTransport(config.mail.smtpUrl);
  } else {
    // No SMTP configured: log the message so the flow is usable in development.
    // (Production without SMTP_URL means emails are NOT delivered — configure it.)
    transport = {
      sendMail: async (msg) => {
        logger.info({ to: msg.to, subject: msg.subject, text: msg.text }, '[mail:dev] not sent (no SMTP_URL)');
      },
    };
    if (config.isProd) logger.warn('SMTP_URL is not set — transactional email is disabled');
  }
  return transport;
}

async function send({ to, subject, text }) {
  await getTransport().sendMail({ from: config.mail.from, to, subject, text });
}

const verifyEmail = (to, token) =>
  send({
    to,
    subject: 'Verify your InterviewAI email',
    text: `Welcome to InterviewAI.\n\nVerify your email: ${config.appBaseUrl}/verify-email?token=${token}\n\nThis link expires in 24 hours.`,
  });

const resetPassword = (to, token) =>
  send({
    to,
    subject: 'Reset your InterviewAI password',
    text: `Reset your password: ${config.appBaseUrl}/reset-password?token=${token}\n\nThis link expires in 1 hour. If you did not request this, ignore this email.`,
  });

module.exports = { send, verifyEmail, resetPassword };
