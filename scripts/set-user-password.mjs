#!/usr/bin/env node
/**
 * Operator CLI (100% zero external dependencies — works directly inside standalone Docker):
 * securely sets or resets a user's password in `public.users` using the exact Web Crypto
 * PBKDF2-SHA256 (100,000 iterations) format and rotating `session_version` (with CAS guard)
 * so existing sessions are immediately revoked.
 *
 * Usage:
 *   NEW_PASSWORD='...' npm run auth:set-password -- --username ahmed
 *   printf '%s' '...' | docker exec -i mohasba-app node scripts/set-user-password.mjs --username ahmed
 *   npm run auth:set-password -- --username ahmed --env /srv/mohasba/.env [--reactivate]
 */
import fs from 'node:fs';
import path from 'node:path';

const PBKDF2_ITERATIONS = 600_000;
const SALT_LENGTH_BYTES = 16;
const DERIVED_KEY_BYTES = 32;
const USERNAME_REGEX = /^[a-z0-9][a-z0-9_-]{2,23}$/;
const encoder = new TextEncoder();

function toBase64Url(bytes) {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_LENGTH_BYTES));
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      hash: 'SHA-256',
      salt: salt.buffer,
      iterations: PBKDF2_ITERATIONS,
    },
    keyMaterial,
    DERIVED_KEY_BYTES * 8,
  );
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${toBase64Url(salt)}$${toBase64Url(new Uint8Array(derived))}`;
}

function loadEnvFileIfNeeded(explicitPath) {
  if (explicitPath) {
    if (!fs.existsSync(explicitPath)) {
      console.error(`Error: Explicit --env file not found: ${explicitPath}`);
      process.exit(1);
    }
    const raw = fs.readFileSync(explicitPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      // Explicit --env overrides ambient shell variables to prevent mutating the wrong DB
      process.env[key] = val;
    }
    return;
  }

  const candidates = [
    path.resolve(process.cwd(), '.env.local'),
    path.resolve(process.cwd(), '.env'),
  ];
  for (const filePath of candidates) {
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
    break;
  }
}

function parseArgs(argv) {
  let username = null;
  let envPath = null;
  let reactivate = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--password' || arg === '-p' || arg.startsWith('--password=')) {
      console.error(
        'Error: Passing password via CLI argv is forbidden. Use NEW_PASSWORD env or stdin.',
      );
      process.exit(1);
    }
    if ((arg === '--username' || arg === '-u') && argv[i + 1]) {
      username = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--username=')) {
      username = arg.slice('--username='.length);
    } else if (arg === '--env' && argv[i + 1]) {
      envPath = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--env=')) {
      envPath = arg.slice('--env='.length);
    } else if (arg === '--reactivate') {
      reactivate = true;
    }
  }
  return { username, envPath, reactivate };
}

async function readMaskedPasswordFromTty() {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stderr.write('Enter new password (6-128 chars, hidden): ');
    const wasRaw = Boolean(stdin.isRaw);
    stdin.setRawMode?.(true);
    stdin.resume();
    let buffer = '';

    const cleanup = () => {
      stdin.setRawMode?.(wasRaw);
      stdin.pause();
      stdin.removeListener('data', onData);
    };

    const onData = (chunk) => {
      const str = chunk.toString('utf8');
      for (const ch of str) {
        if (ch === '\u0003') {
          cleanup();
          process.stderr.write('\n');
          reject(new Error('Aborted.'));
          return;
        }
        if (ch === '\r' || ch === '\n') {
          cleanup();
          process.stderr.write('\n');
          resolve(buffer);
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          buffer = buffer.slice(0, -1);
          continue;
        }
        buffer += ch;
      }
    };

    stdin.on('data', onData);
  });
}

async function readPasswordFromStdin() {
  if (
    typeof process.env.NEW_PASSWORD === 'string' &&
    process.env.NEW_PASSWORD.length > 0
  ) {
    return process.env.NEW_PASSWORD;
  }
  if (!process.stdin.isTTY) {
    const chunks = [];
    for await (const chunk of process.stdin) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
  }
  return readMaskedPasswordFromTty();
}

async function main() {
  const { username: rawUsername, envPath, reactivate } = parseArgs(
    process.argv.slice(2),
  );
  if (!rawUsername) {
    console.error(
      'Usage: node scripts/set-user-password.mjs --username <username> [--env <path>] [--reactivate]',
    );
    process.exit(1);
  }

  const username = rawUsername.trim().toLowerCase();
  if (!USERNAME_REGEX.test(username)) {
    console.error(`Error: Invalid username format "${username}".`);
    process.exit(1);
  }

  loadEnvFileIfNeeded(envPath);

  const supabaseUrl = process.env.SUPABASE_URL?.trim().replace(/\/+$/, '');
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  const postgrestDirectMode =
    process.env.POSTGREST_DIRECT_MODE?.trim().toLowerCase() === 'true';
  if (!supabaseUrl || !serviceKey) {
    console.error(
      'Error: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.',
    );
    process.exit(1);
  }

  const restBaseUrl = postgrestDirectMode ? supabaseUrl : `${supabaseUrl}/rest/v1`;

  let targetHost = supabaseUrl;
  try {
    targetHost = new URL(supabaseUrl).hostname;
  } catch {
    console.error('Error: SUPABASE_URL is not a valid URL.');
    process.exit(1);
  }

  const password = await readPasswordFromStdin();
  if (!password || password.length < 8 || password.length > 128) {
    console.error('Error: Password must be between 8 and 128 characters.');
    process.exit(1);
  }

  const passwordHash = await hashPassword(password);
  const baseHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
  };

  const fetchUrl = `${restBaseUrl}/users?username=eq.${encodeURIComponent(username)}&select=id,username,session_version,is_active`;
  const fetchRes = await fetch(fetchUrl, {
    method: 'GET',
    headers: baseHeaders,
  });
  if (!fetchRes.ok) {
    console.error(
      `Error fetching user (${fetchRes.status}): ${await fetchRes.text()}`,
    );
    process.exit(1);
  }
  const rows = await fetchRes.json();
  const existing = Array.isArray(rows) ? rows[0] : null;
  if (!existing?.id) {
    console.error(`Error: User @${username} not found on ${targetHost}.`);
    process.exit(1);
  }

  const currentVersion = Number(existing.session_version ?? 1);
  const nextVersion = currentVersion + 1;
  const updatePayload = {
    password_hash: passwordHash,
    session_version: nextVersion,
    updated_at: new Date().toISOString(),
    ...(reactivate ? { is_active: true } : {}),
  };

  const patchUrl = `${restBaseUrl}/users?id=eq.${encodeURIComponent(existing.id)}&session_version=eq.${currentVersion}&select=username,session_version,is_active`;
  const patchRes = await fetch(patchUrl, {
    method: 'PATCH',
    headers: {
      ...baseHeaders,
      Prefer: 'return=representation',
    },
    body: JSON.stringify(updatePayload),
  });
  if (!patchRes.ok) {
    console.error(
      `Error updating password (${patchRes.status}): ${await patchRes.text()}`,
    );
    process.exit(1);
  }
  const updatedRows = await patchRes.json();
  const updated = Array.isArray(updatedRows) ? updatedRows[0] : null;
  if (!updated) {
    console.error(
      'Error: Concurrent session_version modification detected. Please re-run the command.',
    );
    process.exit(1);
  }

  // Best-effort revoke all push subscriptions & unused password reset tokens + write audit log
  await Promise.allSettled([
    fetch(
      `${restBaseUrl}/push_subscriptions?user_id=eq.${encodeURIComponent(existing.id)}`,
      { method: 'DELETE', headers: baseHeaders },
    ),
    fetch(
      `${restBaseUrl}/password_reset_tokens?user_id=eq.${encodeURIComponent(existing.id)}&used_at=is.null`,
      { method: 'DELETE', headers: baseHeaders },
    ),
    fetch(`${restBaseUrl}/audit_logs`, {
      method: 'POST',
      headers: baseHeaders,
      body: JSON.stringify({
        user_id: existing.id,
        level: 'WARN',
        category: 'AUTH',
        event_name: 'operator_cli_password_reset',
        summary: `Operator CLI reset password for @${updated.username}.`,
        context: {
          session_version: updated.session_version,
          reactivated: reactivate,
        },
      }),
    }),
  ]);

  console.log(
    `OK: Password updated for @${updated.username} on ${targetHost} (session_version=${updated.session_version}, is_active=${updated.is_active}).`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
