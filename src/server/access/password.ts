export const BOOTSTRAP_LOCKED_HASH = '!BOOTSTRAP_LOCKED!';
export const PBKDF2_ITERATIONS = 100_000;
const SALT_LENGTH_BYTES = 16;
const DERIVED_KEY_BYTES = 32;

const encoder = new TextEncoder();

// Valid dummy PBKDF2 salt & digest used for constant-time timing parity when
// verifying against missing, inactive, malformed, or bootstrap-locked users.
const DUMMY_SALT = new Uint8Array([
  0x3a, 0x91, 0x5c, 0x04, 0x8e, 0x17, 0xd2, 0x6b,
  0x4f, 0xa3, 0x20, 0x79, 0xe8, 0x11, 0x55, 0xc6,
]);

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    const base64 = padded + '='.repeat(padLen);
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function derivePbkdf2Bits(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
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
      salt: salt.buffer as ArrayBuffer,
      iterations,
    },
    keyMaterial,
    DERIVED_KEY_BYTES * 8,
  );
  return new Uint8Array(derived);
}

function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Hashes a plaintext password using Web Crypto PBKDF2-SHA256 (100,000 iterations).
 * Portable across Node 20 Docker and Cloudflare Workers (`workerd` cap = 100k).
 */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(SALT_LENGTH_BYTES));
  const derived = await derivePbkdf2Bits(password, salt, PBKDF2_ITERATIONS);
  return `pbkdf2_sha256$${PBKDF2_ITERATIONS}$${toBase64Url(salt)}$${toBase64Url(derived)}`;
}

/**
 * Verifies a password against a stored PBKDF2-SHA256 hash.
 * Always executes a full PBKDF2 derivation (using a dummy salt when hash is missing,
 * malformed, or `!BOOTSTRAP_LOCKED!`) to prevent username-enumeration timing leaks.
 */
export async function verifyPassword(
  password: string,
  storedHash: string | null | undefined,
): Promise<boolean> {
  if (!storedHash || storedHash === BOOTSTRAP_LOCKED_HASH) {
    await derivePbkdf2Bits(password, DUMMY_SALT, PBKDF2_ITERATIONS);
    return false;
  }

  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2_sha256') {
    await derivePbkdf2Bits(password, DUMMY_SALT, PBKDF2_ITERATIONS);
    return false;
  }

  const iterations = Number(parts[1]);
  const salt = fromBase64Url(parts[2] ?? '');
  const expected = fromBase64Url(parts[3] ?? '');

  if (
    !Number.isInteger(iterations) ||
    iterations < 10_000 ||
    iterations > PBKDF2_ITERATIONS ||
    !salt ||
    salt.length < 8 ||
    !expected ||
    expected.length !== DERIVED_KEY_BYTES
  ) {
    await derivePbkdf2Bits(password, DUMMY_SALT, PBKDF2_ITERATIONS);
    return false;
  }

  const actual = await derivePbkdf2Bits(password, salt, iterations);
  return constantTimeEqualBytes(actual, expected);
}
