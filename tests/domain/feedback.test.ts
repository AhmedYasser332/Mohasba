import { describe, expect, it } from 'vitest';
import {
  FeedbackSubmissionSchema,
  buildPrivateTelegramFeedbackHtml,
  buildPublicGitHubIssuePayload,
  detectSensitiveCredentials,
  formatEscapedTelegramSegment,
  inspectAndScrubForPublicIssue,
  scrubTextForPublicIssue,
} from '@/domain/feedback';

describe('v2.5.2 Feedback Domain — Schema, Credential Blocking, Scrubbing & Telegram HTML', () => {
  it('validates FeedbackSubmissionSchema and rejects control chars or unknown fields', () => {
    const ok = FeedbackSubmissionSchema.safeParse({
      category: 'bug',
      title: 'مشكلة في تحديث الويدجت',
      message: 'زر التحديث أحيانًا يحتاج ضغطتين متتاليتين بعد العودة من السكون.',
      tech_info: {
        app_version: '2.5.2',
        platform: 'android',
        viewport: '360x800',
        language: 'ar',
        theme: 'dark',
        display_mode: 'standalone',
      },
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.data.include_tech_info).toBe(true);
      expect(ok.data.publish_public_issue).toBe(true);
    }

    const crlfTitle = FeedbackSubmissionSchema.safeParse({
      category: 'bug',
      title: 'Line1\nLine2',
      message: 'Valid message longer than ten characters.',
    });
    expect(crlfTitle.success).toBe(false);

    const badViewport = FeedbackSubmissionSchema.safeParse({
      category: 'feedback',
      title: 'Valid title here',
      message: 'Valid message longer than ten characters.',
      tech_info: { viewport: '360x<script>' },
    });
    expect(badViewport.success).toBe(false);

    const badVersionInjection = FeedbackSubmissionSchema.safeParse({
      category: 'bug',
      title: 'Valid title here',
      message: 'Valid message longer than ten characters.',
      tech_info: { app_version: '1`\n![](https://evil.co/t)\n`1' },
    });
    expect(badVersionInjection.success).toBe(false);
  });

  it('detects Mohasba session cookies, device tokens, JWTs, API keys, and recovery codes', () => {
    const cookie =
      'v2.123e4567-e89b-12d3-a456-426614174000.3.1766400000.1769000000.deadbeefcafebabe1234';
    const deviceTok =
      'mhs_dt_123e4567-e89b-12d3-a456-426614174000_abcdef0123456789abcdef0123456789';
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.sig1234567890abc';

    expect(detectSensitiveCredentials(`cookie=${cookie}`)).toContain(
      'mohasba_session_cookie',
    );
    expect(detectSensitiveCredentials(`token=${deviceTok}`)).toContain(
      'mohasba_device_token',
    );
    expect(detectSensitiveCredentials(`auth ${jwt}`)).toContain('jwt');
    expect(detectSensitiveCredentials('code AB3D-EF7G')).toContain(
      'recovery_code',
    );
    expect(detectSensitiveCredentials('code ABCD-LMNP')).toContain(
      'recovery_code',
    );
    expect(detectSensitiveCredentials('code ab3d-l234')).toContain(
      'recovery_code',
    );
    expect(detectSensitiveCredentials('_AB3D-LF7G_')).toContain(
      'recovery_code',
    );
    expect(detectSensitiveCredentials('**AB3D-LF7G**')).toContain(
      'recovery_code',
    );
    expect(detectSensitiveCredentials('recovery code: ABCD-LMNP')).toContain(
      'recovery_code_contextual',
    );
    expect(detectSensitiveCredentials('recovery_code: AB3DLF7G')).toContain(
      'recovery_code_contextual',
    );
    expect(detectSensitiveCredentials('backup_codes: _AB3DLF7G_')).toContain(
      'recovery_code_contextual',
    );
    expect(detectSensitiveCredentials('**Recovery code:** AB3DLF7G')).toContain(
      'recovery_code_contextual',
    );
    expect(
      detectSensitiveCredentials('**كود الاسترداد:** AB3DLF7G'),
    ).toContain('recovery_code_contextual');
    expect(
      detectSensitiveCredentials('كود الاسترداد: AB3DLF7G'),
    ).toContain('recovery_code_contextual');
    // Lowercase normal hyphenated words must NOT false-positive
    expect(
      detectSensitiveCredentials('مشكلة في save-data و user-name'),
    ).toEqual([]);
    expect(
      detectSensitiveCredentials('ملاحظة عادية عن جدول المحاسبة إصدار 2.5.2'),
    ).toEqual([]);
  });

  it('scrubs adjacent phone numbers across newlines and spaces (ASCII and Arabic-Indic)', () => {
    const adjacent = [
      '01012345678',
      '01098765432',
      '01012345678 01098765432',
      '٠١٠١٢٣٤٥٦٧٨',
      '٠١٠٩٨٧٦٥٤٣٢',
    ].join('\n');
    const scrubbed = scrubTextForPublicIssue(adjacent);
    expect(scrubbed).not.toContain('01012345678');
    expect(scrubbed).not.toContain('01098765432');
    expect(scrubbed).not.toContain('٠١٠١٢٣٤٥٦٧٨');
    expect(scrubbed).not.toContain('٠١٠٩٨٧٦٥٤٣٢');
    expect(scrubbed).toContain('[redacted-phone]');
  });

  it('scrubs ASCII/Arabic-Indic/Eastern-Arabic phones, emails, contact links, Markdown, bare URLs, HTML & @mentions', () => {
    const raw = [
      'تواصل معي على test.user@example.com أو +20 101 234 5678',
      'رقم عربي: ٠١٠١٢٣٤٥٦٧٨ ورقم فارسي: ۰۱۰۱۲۳۴۵۶۷۸ في عام 2026 إصدار 2.5.2',
      'واتساب wa.me/201012345678 وتيليجرام t.me/myhandle',
      '![pixel](https://evil.example/track.png) ![ref][1]',
      '[اضغط هنا](https://phish.example/login) ورابط مباشر https://evil.example/a و www.spam.example/b',
      '[1]: https://ref.example/img.png',
      '<script>alert(1)</script> وشكرًا @ahmed_dev و `@victim و ` @victim2 و #42 و other/repo#99',
    ].join('\n');

    const scrubbed = scrubTextForPublicIssue(raw);
    expect(scrubbed).not.toContain('test.user@example.com');
    expect(scrubbed).not.toContain('101 234 5678');
    expect(scrubbed).not.toContain('٠١٠١٢٣٤٥٦٧٨');
    expect(scrubbed).not.toContain('۰۱۰۱۲۳۴۵۶۷۸');
    expect(scrubbed).not.toContain('wa.me');
    expect(scrubbed).not.toContain('t.me/myhandle');
    expect(scrubbed).not.toContain('https://');
    expect(scrubbed).not.toContain('www.spam.example');
    expect(scrubbed).not.toContain('<script>');
    expect(scrubbed).toContain('&lt;script&gt;');
    // Zero-width space breaks live GitHub @mentions (even with stray backticks) & #issue cross-refs
    expect(scrubbed).toContain('@\u200Bahmed_dev');
    expect(scrubbed).toContain('`@\u200Bvictim');
    expect(scrubbed).toContain('` @\u200Bvictim2');
    expect(scrubbed).not.toMatch(/@[A-Za-z0-9]/);
    expect(scrubbed).toContain('#\u200B42');
    expect(scrubbed).toContain('other/repo#\u200B99');
    expect(scrubbed).not.toMatch(/#\d/);
    // Preserves harmless year/version numbers
    expect(scrubbed).toContain('2026');
    expect(scrubbed).toContain('2.5.2');
    expect(scrubbed).toContain('[redacted-email]');
    expect(scrubbed).toContain('[redacted-phone]');
    expect(scrubbed).toContain('[redacted-contact]');
    expect(scrubbed).toContain('[redacted-image]');
    expect(scrubbed).toContain('[redacted-url]');
  });

  it('flags hasSensitiveCredential and builds identity-free GitHub Issue payloads', () => {
    const inspect = inspectAndScrubForPublicIssue(
      'مشكلة تسجيل',
      'هذا التوكن mhs_dt_1234567890abcdef1234567890abcdef لا يعمل',
    );
    expect(inspect.hasSensitiveCredential).toBe(true);
    expect(inspect.scrubbedMessage).toContain('[redacted-token]');
    expect(inspect.scrubbedMessage).not.toContain('mhs_dt_');

    const gh = buildPublicGitHubIssuePayload({
      category: 'enhancement',
      scrubbedTitle: 'إضافة اختصار جديد',
      scrubbedMessage: 'تفاصيل منقّحة تمامًا',
      techInfo: { app_version: '2.5.2', platform: 'desktop' },
    });
    expect(gh.title).toBe('[Feature] إضافة اختصار جديد');
    expect(gh.labels).toEqual(['user-feedback', 'enhancement']);
    expect(gh.body).toContain('`2.5.2`');
    expect(gh.body).toContain('`desktop`');
  });

  it('bounds Telegram HTML safely below 4096 chars without breaking entities or surrogate pairs', () => {
    const adversarial = `${'🔥<&>'.repeat(600)}`;
    const html = buildPrivateTelegramFeedbackHtml({
      category: 'bug',
      username: 'ahmed',
      displayName: 'أحمد <المطور>',
      userIdPrefix: '12345678',
      title: 'عنوان <&> '.repeat(30),
      message: adversarial,
      techInfo: { app_version: '2.5.2', platform: 'web', viewport: '360x800' },
      githubIssueUrl: 'https://github.com/AhmedYasser332/Mohasba/issues/42?q="x"',
    });

    expect(html.length).toBeLessThan(3900);
    expect(html).toContain('@ahmed');
    expect(html).toContain('&lt;المطور&gt;');
    expect(html).toContain(
      'https://github.com/AhmedYasser332/Mohasba/issues/42?q=&quot;x&quot;',
    );
    // Ensure no truncated dangling HTML entity like `&am` or `&l`
    expect(html).not.toMatch(/&(?:a|am|amp|l|lt|g|gt)?…/);

    const tiny = formatEscapedTelegramSegment('🔥<&>🔥<&>', 12);
    expect(tiny.length).toBeLessThanOrEqual(12);
    expect(tiny).not.toMatch(/&(?:a|am|l|g)?…$/);
  });
});
