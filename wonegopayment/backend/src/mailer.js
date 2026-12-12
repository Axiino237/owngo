const nodemailer = require('nodemailer');

let lastMockEmail = null;

function createTransporter() {
  const host = (process.env.SMTP_HOST || '').trim();
  const port = Number(process.env.SMTP_PORT || 465);
  const secure = String(process.env.SMTP_SECURE || (port === 465 ? 'true' : 'false')).toLowerCase() === 'true';
  const user = (process.env.SMTP_USER || '').trim();
  const pass = (process.env.SMTP_PASS || '').trim();

  if (process.env.NODE_ENV !== 'production' && host === 'test_mock') {
    return null;
  }
  if (!host || !user || !pass) {
    throw new Error('SMTP mail credentials are not configured on server');
  }

  return nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass }
  });
}

async function sendAdminResetOtpEmail({ toEmail, toName = 'Admin', otp }) {
  const fromEmail = (process.env.SMTP_USER || 'socialmedia@owngo.in').trim();
  const fromName = (process.env.SMTP_FROM_NAME || 'Owngo Wallet').trim();
  const subject = 'Owngo Wallet Admin — Password Reset OTP';
  const text = [
    `Hello ${toName},`,
    '',
    `Your Owngo Wallet Admin password reset OTP is: ${otp}`,
    '',
    'This code expires in 10 minutes. Do not share it with anyone.',
    '',
    '— Owngo Wallet Security'
  ].join('\n');

  const html = `
    <div style="font-family:Arial,sans-serif;background:#080c14;color:#f8fafc;padding:24px;border-radius:12px;max-width:480px;">
      <div style="font-size:18px;font-weight:700;color:#10b981;margin-bottom:8px;">Owngo Wallet Admin Security</div>
      <p style="color:#cbd5e1;font-size:14px;line-height:1.5;">Hello ${toName},</p>
      <p style="color:#cbd5e1;font-size:14px;line-height:1.5;">Use the 6-digit OTP below to reset your Admin Console password:</p>
      <div style="margin:18px 0;padding:14px 18px;background:#0f1726;border:1px solid rgba(16,185,129,0.35);border-radius:10px;text-align:center;font-size:28px;font-weight:800;letter-spacing:6px;color:#34d399;font-family:monospace;">
        ${otp}
      </div>
      <p style="color:#94a3b8;font-size:12px;">This OTP expires in 10 minutes. If you did not request this reset, ignore this email.</p>
    </div>
  `;

  if (process.env.NODE_ENV !== 'production' && (process.env.SMTP_HOST || '').trim() === 'test_mock') {
    lastMockEmail = { from: `${fromName} <${fromEmail}>`, to: toEmail, subject, otp, text };
    return { ok: true, mocked: true };
  }

  const transporter = createTransporter();
  await transporter.sendMail({
    from: `"${fromName}" <${fromEmail}>`,
    to: toEmail,
    subject,
    text,
    html
  });
  return { ok: true };
}

function getLastMockEmail() {
  return lastMockEmail;
}

module.exports = {
  sendAdminResetOtpEmail,
  getLastMockEmail
};
