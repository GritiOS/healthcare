import { expect, Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Totp } from '../apps/api/src/platform/crypto/totp';
import { MAILPIT } from './env';

export const PASSWORD = 'correct horse battery staple';
export const state = () =>
  JSON.parse(readFileSync(join(__dirname, '.state.json'), 'utf8')) as {
    adminEmail: string;
    adminSetupLink: string;
  };

const usedSteps = new Map<string, number>();
export async function totp(secret: string): Promise<string> {
  let step = Totp.currentStep();
  if ((usedSteps.get(secret) ?? 0) >= step) {
    // Wait for the next 30-second window rather than replaying a used code.
    await new Promise((r) => setTimeout(r, (30 - (Math.floor(Date.now() / 1000) % 30) + 1) * 1000));
    step = Totp.currentStep();
  }
  usedSteps.set(secret, step);
  return Totp.codeAt(secret, step);
}

/** Latest email to `to` containing `path`; returns the link. */
export async function linkFromMail(to: string, path: string): Promise<string> {
  for (let i = 0; i < 30; i++) {
    const search = (await (
      await fetch(`${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)
    ).json()) as { messages: { ID: string }[] };
    for (const m of search.messages ?? []) {
      const msg = (await (await fetch(`${MAILPIT}/api/v1/message/${m.ID}`)).json()) as { Text: string };
      const match = new RegExp(`(http\\S+${path}\\?token=[A-Za-z0-9_-]+)`).exec(msg.Text);
      if (match) return match[1]!;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`No ${path} email for ${to}`);
}

export async function signIn(
  page: Page,
  baseUrl: string,
  email: string,
  totpSecret?: string,
): Promise<string | undefined> {
  await page.goto(`${baseUrl}/login`);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  const enrol = page.getByRole('heading', { name: 'Set up your authenticator app' });
  const verify = page.getByRole('heading', { name: 'Enter your authenticator code' });
  const done = page.getByRole('heading', { name: /Choose a workplace|Tenants|Welcome/ });
  await expect(enrol.or(verify).or(done)).toBeVisible();
  let secret = totpSecret;
  if (await enrol.isVisible()) {
    secret = (await page.locator('code').first().textContent())!.trim();
    await page.getByLabel('6-digit code').fill(await totp(secret));
    await page.getByRole('button', { name: 'Confirm and sign in' }).click();
  } else if (await verify.isVisible()) {
    await page.getByLabel('6-digit code').fill(await totp(secret!));
    await page.getByRole('button', { name: 'Verify' }).click();
  }
  return secret;
}
