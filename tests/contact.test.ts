import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import nodemailer from 'nodemailer';
import { POST, prerender } from '../src/pages/api/contact';

const originalEnv = { ...process.env };
const validBody = {
  name: 'Test Visitor',
  email: 'visitor@example.com',
  phone: '123456789',
  message: 'A test enquiry',
};
const sendMail = mock(async (_message: nodemailer.SendMailOptions) => ({
  messageId: 'test-message',
}));

beforeEach(() => {
  delete process.env.RESEND_API_KEY;
  process.env.SMTP_USER = 'sender@gmail.com';
  process.env.SMTP_PASS = 'test-app-password';
  process.env.MAIL_TO = 'recipient@example.com';
  sendMail.mockClear();
  sendMail.mockImplementation(async () => ({ messageId: 'test-message' }));
  spyOn(nodemailer, 'createTransport').mockReturnValue({ sendMail } as unknown as ReturnType<typeof nodemailer.createTransport>);
  spyOn(console, 'log').mockImplementation(() => {});
  spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  mock.restore();
  for (const key of ['RESEND_API_KEY', 'SMTP_USER', 'SMTP_PASS', 'MAIL_TO']) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
});

async function submit(body: Record<string, unknown>) {
  return POST({
    request: new Request('http://localhost/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  } as Parameters<typeof POST>[0]);
}

test('contact endpoint stays dynamic', () => {
  expect(prerender).toBe(false);
});

test('sends through Gmail using runtime credentials and the visitor as replyTo', async () => {
  const response = await submit(validBody);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ success: true });
  expect(nodemailer.createTransport).toHaveBeenCalledWith({
    service: 'gmail',
    auth: { user: 'sender@gmail.com', pass: 'test-app-password' },
  });
  expect(sendMail).toHaveBeenCalledTimes(1);
  const message = sendMail.mock.calls[0][0];
  expect(message.from).toBe('sender@gmail.com');
  expect(message.to).toBe('recipient@example.com');
  expect(message.replyTo).toBe(validBody.email);
  expect(message.subject).toBe(`Contacto web: ${validBody.name}`);
  for (const value of Object.values(validBody)) expect(message.html).toContain(value);
});

for (const key of ['SMTP_USER', 'SMTP_PASS']) {
  test(`rejects missing ${key} without attempting delivery`, async () => {
    delete process.env[key];
    const response = await submit(validBody);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Mail transport not configured' });
    expect(sendMail).not.toHaveBeenCalled();
  });
}

test('preserves the default recipient', async () => {
  delete process.env.MAIL_TO;
  const response = await submit(validBody);
  expect(response.status).toBe(200);
  expect(sendMail.mock.calls[0][0].to).toBe('elrincon.valdemanco@gmail.com');
});

test('preserves required-field validation', async () => {
  const response = await submit({});
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: 'Missing required fields' });
  expect(sendMail).not.toHaveBeenCalled();
});

test('preserves email validation', async () => {
  const response = await submit({ ...validBody, email: 'invalid' });
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: 'Invalid email format' });
  expect(sendMail).not.toHaveBeenCalled();
});

test('handles SMTP rejection without exposing provider details', async () => {
  sendMail.mockRejectedValueOnce(new Error('Private SMTP diagnostic'));
  const response = await submit(validBody);
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: 'Unable to send email' });
  expect(sendMail).toHaveBeenCalledTimes(1);
});

for (const key of ['SMTP_USER', 'SMTP_PASS']) {
  test(`rejects whitespace-only ${key} before constructing transport`, async () => {
    process.env[key] = ' \t ';
    const response = await submit(validBody);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'Mail transport not configured' });
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });
}

test('contains transport-construction failures without leaking diagnostics', async () => {
  const diagnostic = 'Private SMTP credential diagnostic';
  spyOn(nodemailer, 'createTransport').mockImplementation(() => {
    throw new Error(diagnostic);
  });
  const errors = spyOn(console, 'error').mockImplementation(() => {});
  const response = await submit(validBody);
  expect(response.status).toBe(500);
  expect(await response.json()).toEqual({ error: 'Unable to send email' });
  expect(JSON.stringify(errors.mock.calls)).not.toContain(diagnostic);
  expect(sendMail).not.toHaveBeenCalled();
});
