/// <reference path="../.astro/types.d.ts" />
/// <reference types="astro/client" />

declare namespace NodeJS {
  interface ProcessEnv {
    readonly SMTP_USER?: string;
    readonly SMTP_PASS?: string;
    readonly MAIL_TO?: string;
  }
}

