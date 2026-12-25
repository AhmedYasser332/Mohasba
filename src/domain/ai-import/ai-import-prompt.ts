import { AI_IMPORT_FORMAT_VERSION } from './ai-import-schema';

/**
 * Two-step interactive Arabic prompt for ChatGPT / Gemini / Claude so users can
 * safely migrate their legacy Excel / Google Sheets accountability tracker at
 * zero server AI cost.
 */
export function buildTwoStepAiImportPrompt(todayIso: string): string {
  return `أريد تحويل جدول المحاسبة القديم الخاص بي (الملف/الجدول الذي سأرفقه لك الآن) إلى صيغة الاستيراد الرسمية لتطبيق «جدول المحاسبة» (${AI_IMPORT_FORMAT_VERSION}).

التزم تماماً بهاتين الخطوتين ولا تقفز للخطوة 2 قبل موافقتي:

=== الخطوة 1 (مراجعة وتصنيف عربي مقروء أولاً) ===
اقرأ الملف أو الجدول الذي أرفقته، واستخرج منه كل الفترات والأعمال (وإن وجدت سجلات أيام سابقة، اذكر عددها ونطاق تواريخها).
اعرض لي جدولاً عربياً منظماً يوضح لكل عمل:
1. اسم الفترة (ونوعها: مرتبطة بصلاة/وقت TIME_BOUND مثل الفجر–الشروق، أم مجموعة يومية عامة DAILY_GROUP مثل ورد يومي/أسبوعي)
2. اسم العمل
3. هل يدعم النسبة المئوية؟ (نعم للأعمال المتدرجة كالقرآن والمذاكرة / لا للصلوات والأذكار)
4. الهدف اليومي (إن وُجد، مثل: "صفحتان" أو "20 دقيقة")
5. هل يقبل القضاء إذا فات؟ (نعم / لا)
6. هل يرتبط بالمسجد/الجماعة؟ (نعم / لا)
7. الأيام المستثناة (0=الأحد .. 6=السبت، مثل صيام الاثنين والخميس تُستثنى باقي الأيام)
8. هل تريد استيراد السجلات التاريخية الموجودة في الملف؟ (نعم / لا)

ثم اسألني: «هل هذا التصنيف صحيح أم تريد تعديل أي بند قبل توليد كود JSON؟» وتوقف وانتظر ردي.

=== الخطوة 2 (بعد موافقتي فقط — توليد كود JSON نهائي نظيف) ===
بعد أن أوافق لك، أخرج لي بلوك JSON واحد كامل فقط بدون أي شرح قبله أو بعده، مطابقاً تماماً لهذا الهيكل:

\`\`\`json
{
  "format": "${AI_IMPORT_FORMAT_VERSION}",
  "periods": [
    {
      "title": "الفجر",
      "side": "TIME_BOUND",
      "start_anchor": "FAJR",
      "start_offset_min": 0,
      "end_anchor": "SUNRISE",
      "end_offset_min": 0,
      "actions": [
        {
          "title": "صلاة الفجر جماعة",
          "supports_percentage": false,
          "is_qadaa_eligible": true,
          "is_mosque_action": true,
          "analytics_role": "core_jamaah",
          "default_disabled_days": [],
          "target_label": null
        },
        {
          "title": "ورد القرآن الصباحي",
          "supports_percentage": true,
          "is_qadaa_eligible": true,
          "is_mosque_action": false,
          "analytics_role": "core_habit",
          "default_disabled_days": [],
          "target_label": "صفحتان",
          "target_value": 2,
          "target_unit": "صفحة"
        }
      ]
    },
    {
      "title": "أوراد يومية مرنة",
      "side": "DAILY_GROUP",
      "actions": [
        {
          "title": "صيام التطوع",
          "supports_percentage": false,
          "is_qadaa_eligible": false,
          "is_mosque_action": false,
          "analytics_role": "standard",
          "default_disabled_days": [0, 2, 3, 5, 6],
          "target_label": "الاثنين والخميس"
        }
      ]
    }
  ],
  "logs": [
    {
      "date": "${todayIso}",
      "period": "الفجر",
      "action": "صلاة الفجر جماعة",
      "status": "DONE",
      "note": "ملاحظة اختيارية"
    },
    {
      "date": "${todayIso}",
      "period": "الفجر",
      "action": "ورد القرآن الصباحي",
      "status": "PERCENT",
      "percent": 50
    }
  ]
}
\`\`\`

قواعد صارمة للـ JSON في الخطوة 2:
- قيم anchors المسموحة فقط: FAJR, SUNRISE, DHUHR, ASR, MAGHRIB, ISHA, FIXED_TIME (وعند استخدام FIXED_TIME أضف start_fixed_hhmm أو end_fixed_hhmm بصيغة "HH:MM").
- قيم status المسموحة في logs فقط: "DONE" أو "MISSED" أو "QADAA_DONE" أو "PERCENT" (مع رقم percent بين 1 و 99 فقط؛ النسبة 100 تُكتب DONE والنسبة 0 تُكتب MISSED).
- التواريخ بصيغة YYYY-MM-DD بأرقام إنجليزية فقط بين 2020-01-01 و ${todayIso}.
- مصفوفة logs اختيارية تماماً (اتركها [] لو لم أطلب استيراد السجلات القديمة).
- الحد الأقصى: 20 فترة، 150 عملاً، و 3000 سجل. لا تستخدم أي تعليقات أو فواصل زائدة.`;
}

export const AI_IMPORT_SAMPLE_JSON = JSON.stringify(
  {
    format: AI_IMPORT_FORMAT_VERSION,
    periods: [
      {
        title: 'الفجر',
        side: 'TIME_BOUND',
        start_anchor: 'FAJR',
        start_offset_min: 0,
        end_anchor: 'SUNRISE',
        end_offset_min: 0,
        actions: [
          {
            title: 'صلاة الفجر جماعة',
            supports_percentage: false,
            is_qadaa_eligible: true,
            is_mosque_action: true,
            analytics_role: 'core_jamaah',
            default_disabled_days: [],
          },
          {
            title: 'أذكار الصباح',
            supports_percentage: false,
            is_qadaa_eligible: true,
            is_mosque_action: false,
            analytics_role: 'standard',
            default_disabled_days: [],
          },
        ],
      },
      {
        title: 'ورد اليوم',
        side: 'DAILY_GROUP',
        actions: [
          {
            title: 'قراءة القرآن',
            supports_percentage: true,
            is_qadaa_eligible: true,
            is_mosque_action: false,
            analytics_role: 'core_habit',
            default_disabled_days: [],
            target_label: 'نصف جزء',
            target_value: 10,
            target_unit: 'صفحة',
          },
        ],
      },
    ],
    logs: [],
  },
  null,
  2,
);
