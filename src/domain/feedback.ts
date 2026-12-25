import { z } from 'zod';
import { RECOVERY_CODE_ALPHABET } from './auth-rules';

export const FEEDBACK_CATEGORIES = ['bug', 'enhancement', 'feedback'] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

export const FeedbackCategorySchema = z.enum(FEEDBACK_CATEGORIES);

export const FeedbackTechInfoSchema = z
  .object({
    app_version: z
      .string()
      .trim()
      .max(32)
      .regex(/^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}(?:-[0-9A-Za-z.-]{1,16})?$/)
      .optional(),
    platform: z.enum(['web', 'desktop', 'android']).optional(),
    viewport: z
      .string()
      .trim()
      .regex(/^[0-9]{2,5}x[0-9]{2,5}$/)
      .optional(),
    language: z.enum(['ar', 'en']).optional(),
    theme: z.enum(['dark', 'light']).optional(),
    display_mode: z.enum(['browser', 'standalone']).optional(),
  })
  .strict();

export type FeedbackTechInfo = z.infer<typeof FeedbackTechInfoSchema>;

export const FeedbackSubmissionSchema = z
  .object({
    category: FeedbackCategorySchema,
    title: z
      .string()
      .trim()
      .min(5, 'العنوان يجب أن يكون 5 أحرف على الأقل.')
      .max(120, 'العنوان يجب ألا يتجاوز 120 حرفًا.')
      .refine(
        (v) => !/[\r\n\u0000-\u001f\u007f]/.test(v),
        'العنوان يجب أن يكون سطرًا واحدًا بدون أحرف تحكم.',
      ),
    message: z
      .string()
      .trim()
      .min(10, 'التفاصيل يجب أن تكون 10 أحرف على الأقل.')
      .max(2000, 'التفاصيل يجب ألا تتجاوز 2000 حرف.'),
    include_tech_info: z.boolean().optional().default(true),
    publish_public_issue: z.boolean().optional().default(true),
    tech_info: FeedbackTechInfoSchema.optional(),
    website: z.string().max(200).optional(),
  })
  .strict();

export type FeedbackSubmissionInput = z.infer<typeof FeedbackSubmissionSchema>;

const MOHASBA_SESSION_COOKIE_RE =
  /\bv2\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{16,}\b/g;
const MOHASBA_DEVICE_TOKEN_RE = /\bmhs_dt_[A-Za-z0-9_-]{16,}\b/g;
const JWT_TOKEN_RE =
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const BEARER_TOKEN_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/gi;
const API_KEY_TOKEN_RE =
  /\b(?:ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,})\b/g;
const PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----/g;
const RECOVERY_ALPHABET_CLASS = RECOVERY_CODE_ALPHABET;
// Use ASCII alphanumeric lookaround instead of \b so Markdown underscores/formatting
// (e.g. `_AB3D-LF7G_`, `**AB3D-LF7G**`) never hide a recovery code.
const HYPHENATED_RECOVERY_CODE_UPPER_RE = new RegExp(
  `(?<![A-Za-z0-9])[${RECOVERY_ALPHABET_CLASS}]{4}-[${RECOVERY_ALPHABET_CLASS}]{4}(?![A-Za-z0-9])`,
  'g',
);
const HYPHENATED_RECOVERY_CODE_MIXED_DIGIT_RE = new RegExp(
  `(?<![A-Za-z0-9])(?=[A-Za-z0-9-]*\\d)[${RECOVERY_ALPHABET_CLASS}]{4}-[${RECOVERY_ALPHABET_CLASS}]{4}(?![A-Za-z0-9])`,
  'gi',
);
const CONTEXTUAL_RECOVERY_CODE_RE = new RegExp(
  `((?:recovery(?:[\\s_-]*codes?)?|backup[\\s_-]*codes?|استرداد|أكواد(?:\\s*الاسترداد)?|كود(?:\\s*الاسترداد)?)[\\s:：\\-*\`_~]{1,12})(${`[${RECOVERY_ALPHABET_CLASS}]{4}[\\s-]?[${RECOVERY_ALPHABET_CLASS}]{4}`})(?![A-Za-z0-9])`,
  'gi',
);

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\b/g;
const CONTACT_LINK_RE =
  /\b(?:https?:\/\/)?(?:www\.)?(?:wa\.me|api\.whatsapp\.com|t\.me|telegram\.me)\/[^\s<>()]+/gi;
// Never cross line boundaries (\n/\r), and conservatively redact any horizontal run
// containing >= 9 phone digits (prevents two adjacent phone numbers bypassing <= 15 check).
const PHONE_CANDIDATE_RE =
  /(?:\+|＋|00|٠٠|۰۰)?(?:[\d٠-٩۰-۹][ \t().-]*){9,}/g;

const MD_IMAGE_INLINE_RE = /!\[[^\]]*\]\([^)]*\)/g;
const MD_IMAGE_REF_RE = /!\[[^\]]*\]\[[^\]]*\]/g;
const MD_LINK_INLINE_RE = /\[([^\]]+)\]\([^)]*\)/g;
const MD_LINK_REF_DEF_RE = /^\s*\[[^\]]+\]:\s*\S+.*$/gm;
const BARE_URL_RE = /\b(?:https?:\/\/[^\s<>()]+|www\.[^\s<>()]+)/gi;
const GITHUB_MENTION_RE = /@([A-Za-z0-9])/g;
const GITHUB_ISSUE_REF_RE = /(\b[\w.-]+\/[\w.-]+)?#(\d+)/g;

function normalizeArabicDigits(text: string): string {
  return text
    .replace(/[٠-٩]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0));
}

function redactPhoneNumbers(text: string): string {
  return text.replace(PHONE_CANDIDATE_RE, (match) => {
    const normalizedDigits = normalizeArabicDigits(match).replace(/\D/g, '');
    if (normalizedDigits.length >= 9) {
      return '[redacted-phone]';
    }
    return match;
  });
}

/**
 * Detects high-confidence application credentials or secret tokens that MUST NEVER
 * be published to a public GitHub issue.
 */
export function detectSensitiveCredentials(text: string): string[] {
  const hits: string[] = [];
  const checks: Array<[string, RegExp]> = [
    ['mohasba_session_cookie', MOHASBA_SESSION_COOKIE_RE],
    ['mohasba_device_token', MOHASBA_DEVICE_TOKEN_RE],
    ['jwt', JWT_TOKEN_RE],
    ['bearer_token', BEARER_TOKEN_RE],
    ['api_key', API_KEY_TOKEN_RE],
    ['pem_private_key', PEM_PRIVATE_KEY_RE],
    ['recovery_code', HYPHENATED_RECOVERY_CODE_UPPER_RE],
    ['recovery_code', HYPHENATED_RECOVERY_CODE_MIXED_DIGIT_RE],
    ['recovery_code_contextual', CONTEXTUAL_RECOVERY_CODE_RE],
  ];
  for (const [label, regex] of checks) {
    regex.lastIndex = 0;
    if (regex.test(text) && !hits.includes(label)) {
      hits.push(label);
    }
  }
  return hits;
}

/**
 * Deterministically scrubs PII, credentials, raw HTML, Markdown links/images,
 * bare URLs (preventing GFM autolinks/phishing), and @mentions for public GitHub Issues.
 */
export function scrubTextForPublicIssue(raw: string): string {
  let out = raw;

  // 1. Credentials & tokens
  out = out.replace(PEM_PRIVATE_KEY_RE, '[redacted-token]');
  out = out.replace(MOHASBA_SESSION_COOKIE_RE, '[redacted-token]');
  out = out.replace(MOHASBA_DEVICE_TOKEN_RE, '[redacted-token]');
  out = out.replace(JWT_TOKEN_RE, '[redacted-token]');
  out = out.replace(BEARER_TOKEN_RE, '[redacted-token]');
  out = out.replace(API_KEY_TOKEN_RE, '[redacted-token]');
  out = out.replace(HYPHENATED_RECOVERY_CODE_UPPER_RE, '[redacted-code]');
  out = out.replace(HYPHENATED_RECOVERY_CODE_MIXED_DIGIT_RE, '[redacted-code]');
  out = out.replace(CONTEXTUAL_RECOVERY_CODE_RE, '$1[redacted-code]');

  // 2. Contact links, emails & ASCII/Arabic-Indic phones
  out = out.replace(CONTACT_LINK_RE, '[redacted-contact]');
  out = out.replace(EMAIL_RE, '[redacted-email]');
  out = redactPhoneNumbers(out);

  // 3. Markdown images, reference links & bare URLs
  out = out.replace(MD_IMAGE_INLINE_RE, '[redacted-image]');
  out = out.replace(MD_IMAGE_REF_RE, '[redacted-image]');
  out = out.replace(MD_LINK_INLINE_RE, '$1 [redacted-url]');
  out = out.replace(MD_LINK_REF_DEF_RE, '[redacted-url]');
  out = out.replace(BARE_URL_RE, '[redacted-url]');

  // 4. Raw HTML angle brackets, GitHub @mentions & #issue/PR cross-references
  // Zero-width space neutralises @mentions and #N references even when prefixed with stray backticks.
  out = out.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  out = out.replace(GITHUB_MENTION_RE, '@\u200B$1');
  out = out.replace(GITHUB_ISSUE_REF_RE, (_, repo: string | undefined, num: string) =>
    `${repo ?? ''}#\u200B${num}`,
  );

  return out.trim();
}

export interface PublicIssueScrubResult {
  scrubbedTitle: string;
  scrubbedMessage: string;
  detectedCredentials: string[];
  hasSensitiveCredential: boolean;
}

export function inspectAndScrubForPublicIssue(
  title: string,
  message: string,
): PublicIssueScrubResult {
  const combined = `${title}\n${message}`;
  const detectedCredentials = detectSensitiveCredentials(combined);
  return {
    scrubbedTitle: scrubTextForPublicIssue(title),
    scrubbedMessage: scrubTextForPublicIssue(message),
    detectedCredentials,
    hasSensitiveCredential: detectedCredentials.length > 0,
  };
}

export function truncateByCodePoints(
  text: string,
  maxCodePoints: number,
): string {
  if (maxCodePoints <= 0) return '';
  const cps = Array.from(text);
  if (cps.length <= maxCodePoints) return text;
  if (maxCodePoints === 1) return '…';
  return `${cps.slice(0, maxCodePoints - 1).join('')}…`;
}

export function escapeTelegramHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function formatEscapedTelegramSegment(
  raw: string,
  maxEscapedChars: number,
): string {
  if (maxEscapedChars <= 0) return '';
  const cps = Array.from(raw);
  let hi = cps.length;
  let candidate = escapeTelegramHtml(raw);
  if (candidate.length <= maxEscapedChars) {
    return candidate;
  }
  let lo = 0;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    const sliced =
      mid < cps.length ? `${cps.slice(0, Math.max(0, mid - 1)).join('')}…` : raw;
    const escaped = escapeTelegramHtml(sliced);
    if (escaped.length <= maxEscapedChars) {
      lo = mid;
      candidate = escaped;
    } else {
      hi = mid - 1;
    }
  }
  if (lo === 0) return '';
  const finalRaw =
    lo < cps.length ? `${cps.slice(0, Math.max(0, lo - 1)).join('')}…` : raw;
  return escapeTelegramHtml(finalRaw);
}

const CATEGORY_LABELS: Record<FeedbackCategory, { ar: string; badge: string }> = {
  bug: { ar: 'بلاغ عطل', badge: '🐛 Bug' },
  enhancement: { ar: 'اقتراح ميزة', badge: '💡 Feature' },
  feedback: { ar: 'ملاحظة عامة', badge: '💬 Feedback' },
};

export function buildPublicGitHubIssuePayload(params: {
  category: FeedbackCategory;
  scrubbedTitle: string;
  scrubbedMessage: string;
  techInfo?: FeedbackTechInfo;
}): { title: string; body: string; labels: string[] } {
  const { category, scrubbedTitle, scrubbedMessage, techInfo } = params;
  const prefix =
    category === 'bug'
      ? '[Bug]'
      : category === 'enhancement'
        ? '[Feature]'
        : '[Feedback]';

  const techLines: string[] = [];
  if (techInfo) {
    if (techInfo.app_version) techLines.push(`- **Version:** \`${techInfo.app_version}\``);
    if (techInfo.platform) techLines.push(`- **Platform:** \`${techInfo.platform}\``);
    if (techInfo.viewport) techLines.push(`- **Viewport:** \`${techInfo.viewport}\``);
    if (techInfo.language) techLines.push(`- **Language:** \`${techInfo.language}\``);
    if (techInfo.theme) techLines.push(`- **Theme:** \`${techInfo.theme}\``);
    if (techInfo.display_mode) techLines.push(`- **Display:** \`${techInfo.display_mode}\``);
  }

  const bodyParts = [
    '### Details',
    scrubbedMessage,
    ...(techLines.length > 0 ? ['', '### Technical Environment', ...techLines] : []),
    '',
    '---',
    '_Submitted via Mohasba in-app feedback (PII-scrubbed automatically; no user identity attached)._',
  ];

  return {
    title: `${prefix} ${truncateByCodePoints(scrubbedTitle, 110)}`,
    body: bodyParts.join('\n'),
    labels: ['user-feedback', category],
  };
}

export function buildPrivateTelegramFeedbackHtml(params: {
  category: FeedbackCategory;
  username: string;
  displayName: string | null;
  userIdPrefix: string;
  title: string;
  message: string;
  techInfo?: FeedbackTechInfo;
  githubIssueUrl?: string | null;
  githubStatusNote?: string | null;
}): string {
  const meta = CATEGORY_LABELS[params.category];
  const safeSender = escapeTelegramHtml(
    params.displayName
      ? `${params.displayName} (@${params.username})`
      : `@${params.username}`,
  );
  const safeUid = escapeTelegramHtml(params.userIdPrefix);
  const safeTitle = formatEscapedTelegramSegment(params.title, 260);

  const techTokens: string[] = [];
  if (params.techInfo) {
    if (params.techInfo.app_version) techTokens.push(`v${params.techInfo.app_version}`);
    if (params.techInfo.platform) techTokens.push(params.techInfo.platform);
    if (params.techInfo.viewport) techTokens.push(params.techInfo.viewport);
    if (params.techInfo.theme) techTokens.push(params.techInfo.theme);
    if (params.techInfo.display_mode) techTokens.push(params.techInfo.display_mode);
  }

  const footerLines: string[] = [];
  if (techTokens.length > 0) {
    footerLines.push(`<i>Tech: ${escapeTelegramHtml(techTokens.join(' · '))}</i>`);
  }
  if (params.githubIssueUrl) {
    const safeUrl = escapeTelegramHtml(params.githubIssueUrl);
    footerLines.push(`🔗 <a href="${safeUrl}">GitHub Issue</a>`);
  } else if (params.githubStatusNote) {
    footerLines.push(`<i>GitHub: ${escapeTelegramHtml(params.githubStatusNote)}</i>`);
  }

  const header = `<b>[Mohasba ${escapeTelegramHtml(meta.badge)} — ${escapeTelegramHtml(meta.ar)}]</b>\n<b>From:</b> ${safeSender} (<code>${safeUid}</code>)\n<b>Title:</b> ${safeTitle}\n\n`;
  const footer = footerLines.length > 0 ? `\n\n${footerLines.join('\n')}` : '';

  // Keep total message strictly below 3900 chars (Telegram cap is 4096) by bounding raw body before wrapping.
  const maxBodyEscaped = Math.max(200, 3500 - header.length - footer.length);
  const safeMessage = formatEscapedTelegramSegment(params.message, maxBodyEscaped);

  return `${header}${safeMessage}${footer}`;
}
