#!/usr/bin/env node
/**
 * Generates a fresh VAPID keypair for Native Web Push notifications (RFC 8292).
 *
 * Usage:
 *   npm run generate:vapid
 *
 * Copy the output lines into your server `.env` / `.env.local` file and replace
 * `VAPID_SUBJECT` with your real operator `mailto:` or `https://` URL.
 * NEVER commit `VAPID_PRIVATE_KEY` to git.
 */
import { generateVAPIDKeys } from 'web-push';

const { publicKey, privateKey } = generateVAPIDKeys();

console.log('# Generated VAPID keys for Mohasba Tracker Web Push');
console.log('# Add these to your server-only .env / .env.local (NEVER commit VAPID_PRIVATE_KEY):');
console.log(`VAPID_PUBLIC_KEY=${publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${privateKey}`);
console.log('VAPID_SUBJECT=mailto:admin@example.com');
