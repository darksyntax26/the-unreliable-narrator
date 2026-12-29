import readline from 'node:readline';
import {
  hashPassword,
  isValidEmailFormat,
  normalizeEmail,
  validatePasswordPolicy,
} from '../auth/password.js';
import { config } from '../config.js';
import { DuplicateEmailError } from '../repositories/accountRepository.js';
import { createRepositoriesAsync } from '../repositories/createRepositories.js';

function sanitizeDisplayName(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 80);
}

function promptLine(question: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

function promptSecret(question: string): Promise<string> {
  if (!process.stdin.isTTY) {
    return promptLine(question);
  }
  return new Promise((resolve, reject) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw;
    let value = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
      process.stdout.write('\n');
    };

    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\u0003') {
          cleanup();
          reject(new Error('Aborted by user.'));
          return;
        }
        if (ch === '\r' || ch === '\n') {
          cleanup();
          resolve(value);
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
          }
          continue;
        }
        value += ch;
      }
    };

    stdin.on('data', onData);
  });
}

async function main() {
  // Reject positional CLI arguments so passwords can never leak via shell history or ps.
  if (process.argv.slice(2).length > 0) {
    console.error(
      'Do not pass credentials as CLI arguments. Set ADMIN_EMAIL, ADMIN_PASSWORD, and optional ADMIN_DISPLAY_NAME environment variables or use interactive prompts.',
    );
    process.exit(1);
  }

  if (config.dbProvider === 'json') {
    console.error(
      'Refusing to provision an admin account with DB_PROVIDER=json (in-memory accounts are not durable). Use DB_PROVIDER=sqlite or DB_PROVIDER=postgres.',
    );
    process.exit(1);
  }

  const rawEmail =
    process.env.ADMIN_EMAIL !== undefined
      ? process.env.ADMIN_EMAIL
      : await promptLine('Admin email: ');
  const email = normalizeEmail(rawEmail);
  if (!isValidEmailFormat(email)) {
    console.error('Invalid admin email format.');
    process.exit(1);
  }

  const rawDisplayName =
    process.env.ADMIN_DISPLAY_NAME !== undefined
      ? process.env.ADMIN_DISPLAY_NAME
      : process.stdin.isTTY
        ? await promptLine('Admin display name [Archive Administrator]: ')
        : 'Archive Administrator';
  const displayName = sanitizeDisplayName(rawDisplayName) || 'Archive Administrator';

  const password =
    process.env.ADMIN_PASSWORD !== undefined
      ? process.env.ADMIN_PASSWORD
      : await promptSecret('Admin password (min 12 chars): ');
  const policy = validatePasswordPolicy(password, { isAdmin: true });
  if (!policy.valid) {
    console.error(`Admin password rejected: ${policy.reason}`);
    process.exit(1);
  }

  const repositories = await createRepositoriesAsync();
  try {
    const passwordHash = await hashPassword(password);
    const created = await repositories.accountRepo.provisionAdminAccount({
      email,
      displayName,
      passwordHash,
      actorAccountId: null,
    });
    // Strictly output non-sensitive summary only (never password or hash).
    console.log(
      JSON.stringify({
        ok: true,
        id: created.id,
        email: created.email,
        displayName: created.displayName,
        role: created.role,
        createdAt: created.createdAt,
      }),
    );
  } catch (err) {
    if (err instanceof DuplicateEmailError) {
      console.error('An account with that email already exists.');
      process.exitCode = 1;
      return;
    }
    console.error(
      'Failed to provision admin account:',
      err instanceof Error ? err.message : 'unknown error',
    );
    process.exitCode = 1;
  } finally {
    await repositories.close();
  }
}

main().catch((err) => {
  console.error('Provisioning failed:', err instanceof Error ? err.message : 'unknown error');
  process.exit(1);
});
