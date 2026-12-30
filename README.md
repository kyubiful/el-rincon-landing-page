# El Rincón landing page

Astro landing page with a server-rendered contact endpoint using Nodemailer and Gmail.
Bun 1.4.5 is the package manager and runtime, including for the Astro CLI.

## Local development

```sh
bun install --frozen-lockfile
cp .env.example .env
bun run dev
```

Open the URL printed by Astro. Set your own mail credentials in `.env`; never
commit them.

| Command | Purpose |
| --- | --- |
| `bun run dev` | Start the development server |
| `bun run build` | Build static pages and the contact server into `dist/` |
| `bun run preview` | Preview the production build locally |
| `bun run start` | Run the built production server |
| `bun test` | Run contact endpoint tests without sending email |

Build before running `start`. Supply environment variables to the production
process; Bun also loads a local `.env` file when present.

## Docker

```sh
docker build -t el-rincon .
docker run --rm -p 4321:4321 --env-file .env el-rincon
```

Visit `http://localhost:4321`. The multi-stage image builds with Bun, installs
production dependencies separately, and runs as the non-root `bun` user.
Local dependencies, generated files, and `.env` files are excluded from the build.

## Dokploy

Create an application connected to this repository, then configure:

| Setting | Value |
| --- | --- |
| Build type | Dockerfile |
| Dockerfile path | `Dockerfile` |
| Docker context path | `.` |
| Docker build stage | Leave empty (final runtime stage) |
| Domain container port | `4321` |

Add these **runtime environment variables** in Dokploy before deploying:

| Variable | Purpose |
| --- | --- |
| `SMTP_USER` | Gmail account used to authenticate and send mail |
| `SMTP_PASS` | Google app password, not the normal account password |
| `MAIL_TO` | Recipient address |

Use `.env.example` as the template. Do not pass mail credentials as Docker build
arguments. `HOST=0.0.0.0` and `PORT=4321` are already set in the image.
Changing runtime variables requires restarting/redeploying the container, not
rebuilding the site.

### Gmail setup

1. Enable two-step verification on the sending Google account.
2. Create an [app password](https://support.google.com/accounts/answer/185833).
   If the account does not offer this option, this password-based setup cannot
   be used; OAuth2 would require a separate configuration.
3. Set `SMTP_USER` to that Gmail address and `SMTP_PASS` to the app password
   without display spaces. Never use your normal Google password.
4. Set `MAIL_TO` to the recipient address. The sender is always `SMTP_USER`;
replying to a message addresses the visitor who submitted the form.

The server must allow outbound SMTP connections to Gmail. Google sending limits
and account security restrictions still apply. Remove the old `RESEND_API_KEY`
and `MAIL_FROM` variables from your deployment.

The contact endpoint accepts JSON requests up to 32 KiB. It requires a name,
email address, and message; the phone number is optional. Field limits are
120, 254, 4,000, and 32 characters respectively. Mail is sent as plain text.
The application allows up to 10 SMTP attempts per rolling minute per running
process, shared across visitors. The limit does not store IP addresses or
visitor details. It resets when the process restarts and is not shared across
replicas. Excess attempts return `429` and a `Retry-After` header; apply
cross-replica or per-client limits at the trusted reverse proxy if needed.

After deployment, check the landing page and submit the contact form with your
own test details. Without `SMTP_USER` or `SMTP_PASS`, `/api/contact` returns a
configuration error instead of sending mail. Automated tests mock the transport;
they do not verify Google credentials or actual delivery.
