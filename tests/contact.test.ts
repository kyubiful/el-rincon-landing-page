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
let now = 0;

beforeEach(() => {
  now += 60_000;
  spyOn(Date, 'now').mockImplementation(() => now);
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

async function submitRequest(body: string, contentType = 'application/json') {
  return POST({
    request: new Request('http://localhost/api/contact', {
      method: 'POST',
      headers: { 'Content-Type': contentType },
      body,
    }),
  } as Parameters<typeof POST>[0]);
}

function submit(body: unknown) {
  return submitRequest(JSON.stringify(body));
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
  for (const value of Object.values(validBody)) expect(message.text).toContain(value);
  expect(message.html).toBeUndefined();
});

test('accepts a contact enquiry with an omitted or empty phone', async () => {
  const { phone, ...withoutPhone } = validBody;
  for (const body of [withoutPhone, { ...withoutPhone, phone: '' }]) {
    const response = await submit(body);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ success: true });
  }
  expect(sendMail).toHaveBeenCalledTimes(2);
  for (const [mail] of sendMail.mock.calls) expect(mail.text).not.toContain('Teléfono:');
});

test('rejects submissions that are not JSON', async () => {
  const response = await submitRequest(JSON.stringify(validBody), 'text/plain');
  expect(response.status).toBe(415);
  expect(await response.json()).toEqual({ error: 'Expected application/json' });
  expect(sendMail).not.toHaveBeenCalled();
});

test('rejects an unreadable JSON submission or a non-object body', async () => {
  for (const body of ['', 'null', '[]']) {
    const response = await submitRequest(body);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Invalid request body' });
  }
  expect(sendMail).not.toHaveBeenCalled();
});

test('rejects a request above the body size limit without delivering mail', async () => {
  const response = await submit({ ...validBody, message: 'a'.repeat(32_768) });
  expect(response.status).toBe(413);
  expect(await response.json()).toEqual({ error: 'Request body too large' });
  expect(sendMail).not.toHaveBeenCalled();
});

test('rejects fields of the wrong type or over the field length limits', async () => {
  for (const fields of [
    { phone: 123456789 },
    { name: 'a'.repeat(121) },
    { email: `${'a'.repeat(246)}@example.com` },
    { phone: '1'.repeat(33) },
    { message: 'a'.repeat(4_001) },
  ]) {
    const response = await submit({ ...validBody, ...fields });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'Invalid contact fields' });
  }
  expect(sendMail).not.toHaveBeenCalled();
});

test('accepts a formatted international phone and rejects non-phone text', async () => {
  const rejected = await submit({ ...validBody, phone: 'No phone available' });
  expect(rejected.status).toBe(400);
  expect(await rejected.json()).toEqual({ error: 'Invalid phone format' });
  expect(sendMail).not.toHaveBeenCalled();

  const phone = '+34 (600) 123 456';
  const accepted = await submit({ ...validBody, phone });
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toEqual({ success: true });
  expect(sendMail).toHaveBeenCalledTimes(1);
  expect(sendMail.mock.calls[0][0].text).toContain(`Teléfono: ${phone}`);
});

for (const [fields, error] of [
  [{ email: 'alex..test@example.com' }, 'Invalid email format'],
  [{ phone: '(123 456 7890' }, 'Invalid phone format'],
] as const) {
  test(`rejects a contact formatting mistake: ${error}`, async () => {
    const response = await submit({ ...validBody, ...fields });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error });
    expect(nodemailer.createTransport).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });
}

test('allows ten delivery attempts per window and recovers after the wait', async () => {
  for (let attempt = 0; attempt < 10; attempt++) {
    expect((await submit(validBody)).status).toBe(200);
  }
  now += 10_000;
  const limited = await submit(validBody);
  expect(limited.status).toBe(429);
  expect(limited.headers.get('Retry-After')).toBe('50');
  expect(await limited.json()).toEqual({ error: 'Too many contact submissions' });
  expect(sendMail).toHaveBeenCalledTimes(10);

  now += 50_000;
  expect((await submit(validBody)).status).toBe(200);
  expect(sendMail).toHaveBeenCalledTimes(11);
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
