import type { APIRoute } from 'astro';
import nodemailer from 'nodemailer';
import { CONTACT_FIELD_LIMITS } from '../../data/contact-limits';

export const prerender = false;

const MAX_BODY_BYTES = 32 * 1024;
const MAX_DELIVERY_ATTEMPTS = 10;
const WINDOW_MS = 60_000;
const deliveryAttempts: number[] = [];
type ContactField = keyof typeof CONTACT_FIELD_LIMITS;

function json(body: { error: string } | { success: true }, status: number, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

async function readBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return { state: 'invalid' } as const;

  const buffer = new Uint8Array(MAX_BODY_BYTES);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        return { state: 'too-large' } as const;
      }
      buffer.set(value, size);
      size += value.byteLength;
    }

    const body: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)));
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return { state: 'invalid' } as const;
    }
    return { state: 'ok', body: body as Record<string, unknown> } as const;
  } catch {
    return { state: 'invalid' } as const;
  } finally {
    reader.releaseLock();
  }
}

function reserveDeliveryAttempt() {
  const now = Date.now();
  while (deliveryAttempts.length && now - deliveryAttempts[0] >= WINDOW_MS) {
    deliveryAttempts.shift();
  }
  if (deliveryAttempts.length >= MAX_DELIVERY_ATTEMPTS) {
    return Math.max(1, Math.ceil((deliveryAttempts[0] + WINDOW_MS - now) / 1000));
  }
  deliveryAttempts.push(now);
  return 0;
}

export const POST: APIRoute = async ({ request }) => {
  const contentType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    return json({ error: 'Expected application/json' }, 415);
  }

  const parsed = await readBody(request);
  if (parsed.state === 'too-large') return json({ error: 'Request body too large' }, 413);
  if (parsed.state === 'invalid') return json({ error: 'Invalid request body' }, 400);

  const fields = {} as Record<ContactField, string>;
  for (const field of Object.keys(CONTACT_FIELD_LIMITS) as ContactField[]) {
    const value = parsed.body[field];
    if (value === undefined) {
      fields[field] = '';
    } else if (typeof value !== 'string' || value.length > CONTACT_FIELD_LIMITS[field]) {
      return json({ error: 'Invalid contact fields' }, 400);
    } else {
      fields[field] = value.trim();
    }
  }

  const { name, email, phone, message } = fields;
  if (!name || !email || !message) return json({ error: 'Missing required fields' }, 400);
  if (/[\u0000-\u001f\u007f]/.test(name)) return json({ error: 'Invalid contact fields' }, 400);

  const emailRegex = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9-]+\.)+[a-z0-9-]+$/i;
  if (!emailRegex.test(email)) return json({ error: 'Invalid email format' }, 400);

  const phoneRegex = /^\+?(?:[\d. -]|\(\d(?:[\d. -]*\d)?\))+$/;
  if (phone && (!phoneRegex.test(phone) || !/^\d{6,15}$/.test(phone.replace(/\D/g, '')))) {
    return json({ error: 'Invalid phone format' }, 400);
  }

  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS?.trim();
  if (!user || !pass) {
    return json({ error: 'Mail transport not configured' }, 500);
  }

  const retryAfter = reserveDeliveryAttempt();
  if (retryAfter) {
    return json({ error: 'Too many contact submissions' }, 429, { 'Retry-After': String(retryAfter) });
  }

  try {
    const transport = nodemailer.createTransport({
      service: 'gmail',
      auth: { user, pass },
    });
    await transport.sendMail({
      from: user,
      to: process.env.MAIL_TO ?? 'elrincon.valdemanco@gmail.com',
      replyTo: email,
      subject: `Contacto web: ${name}`,
      text: [
        'Nuevo mensaje de contacto',
        '',
        `Nombre: ${name}`,
        `Email: ${email}`,
        ...(phone ? [`Teléfono: ${phone}`] : []),
        '',
        'Mensaje:',
        message,
      ].join('\n'),
    });
  } catch {
    console.error('[contact] Unable to send email through Gmail');
    return json({ error: 'Unable to send email' }, 500);
  }

  console.log('[contact] Email sent');
  return json({ success: true }, 200);
};
