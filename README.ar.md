<div align="center">

<img src="public/icons/icon-192.png" alt="شعار جدول المحاسبة" width="88" height="88" />

# جدول المحاسبة · Mohasba Tracker

**تطبيق مفتوح المصدر لمحاسبة النفس والعبادات والأوراد اليومية — يعمل بدون إنترنت على الويب وسطح المكتب والأندرويد.**  
مُصمَّم لتسجيل أعمالك بعد الصلاة في أقل من 3 ثوانٍ بيد واحدة، مع جدول أسبوعي شامل على الكمبيوتر.

[![أحدث إصدار](https://img.shields.io/github/v/release/AhmedYasser332/Mohasba?style=flat-square&color=0d6e6e&label=Release)](https://github.com/AhmedYasser332/Mohasba/releases/latest)
[![حالة البناء](https://img.shields.io/github/actions/workflow/status/AhmedYasser332/Mohasba/ci.yml?branch=main&style=flat-square&label=CI)](https://github.com/AhmedYasser332/Mohasba/actions/workflows/ci.yml)
[![المنصات](https://img.shields.io/badge/Platforms-Web%20%C2%B7%20Windows%20%C2%B7%20Linux%20%C2%B7%20macOS%20%C2%B7%20Android-1f2937?style=flat-square)](#-التحميل-والتثبيت)
[![Nix Flake](https://img.shields.io/badge/Nix-Flake-5277C3?style=flat-square&logo=nixos&logoColor=white)](flake.nix)
[![الرخصة: MIT](https://img.shields.io/badge/License-MIT-0d6e6e?style=flat-square)](LICENSE)

**[English (README.md)](README.md)** · **[التحميل](#-التحميل-والتثبيت)** · **[لقطات الشاشة](#-لقطات-من-التطبيق)** · **[الاستضافة الذاتية](docs/SELF-HOSTING.md)** · **[التطوير](docs/DEVELOPMENT.md)**

<br />

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/desktop-weekly-dark.png" />
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/screenshots/desktop-weekly-light.png" />
  <img alt="جدول المحاسبة — الجدول الأسبوعي بوضع النظرة الواحدة" src="docs/assets/screenshots/desktop-weekly-light.png" width="100%" />
</picture>

<sub><em>الجدول الأسبوعي بوضع «نظرة واحدة» — يتبدّل تلقائيًا بين الوضع الفاتح والداكن حسب مظهر GitHub لديك.</em></sub>

</div>

---

<div dir="rtl">

## لماذا جدول المحاسبة؟

أغلب تطبيقات العادات تفترض أن اليوم يبدأ منتصف الليل وتعتمد على اتصال دائم بالإنترنت وتزدحم بإشعارات مشتتة. **جدول المحاسبة** بُني خصيصًا ليناسب يوم المسلم وخصوصية عباداته:

| | الميزة | ما يقدّمه لك التطبيق |
|---|---|---|
| ⚡ | **تسجيل فوري بدون إنترنت (`<3` ثوانٍ)** | حفظ محلي فوري مع شريط تراجع لمدة 5 ثوانٍ، ومزامنة لحظية بين أجهزتك بمجرد توفر الإنترنت. يعمل بكفاءة كاملة حتى في وضع الطيران. |
| 🕌 | **محرك مواقيت محلي وتقويم هجري** | حساب محلي كامل لمواقيت الصلاة بدون أي خوادم خارجية، مع اختيار بداية اليوم من **الفجر** أو **المغرب** أو **منتصف الليل**، وتقويم أم القرى وتنبيه هادئ للأيام البيض. |
| 📊 | **جدول أسبوعي شامل وقضاء وتطوير للأهداف** | وضع **نظرة واحدة** بدون تمرير على الديسكتوب مع تحكم كامل بلوحة المفاتيح، ومتابعة تلقائية لأعمال **القضاء**، وميزة **تطوير الهدف** لزيادة وردك دون التأثير على سجل الأيام السابقة. |
| 📈 | **تحليلات متقدمة وتصدير PDF بخصوصية كاملة** | خريطة التزام لـ `7/30/90` يومًا، ومقارنة أسبوعية، و**المراجعة الأسبوعية** بسجل تاريخي مفتوح، ونافذة **معاينة وتصدير النظرة الواحدة** لإخفاء أي عمل خاص قبل الطباعة دون ترك أي أثر. |
| 🔔 | **تنبيهات طبيعية بدون موسيقى وفترات هدوء** | حتى 60 تنبيهًا متزامنًا بـ 12 صوتًا طبيعيًا (صفر موسيقى تمامًا)، وفترات هدوء تلقائية أثناء أوقات الصلاة، وإسكات متزامن للمنبه بين الكمبيوتر والموبايل. |
| 🔒 | **استضافة ذاتية وخصوصية تامة** | شغّله لاستخدامك الشخصي أو لمجموعة صغيرة من الأصدقاء عبر Docker مع PostgreSQL 17، وتشفير محلي لبيانات الجلسة، ونسخ احتياطي يومي مشفّر. |

---

## لقطات من التطبيق

### التحليلات ومعاينة وتصدير الملخص (PDF / CSV)

</div>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/screenshots/desktop-analytics-dark.png" alt="التحليلات وخريطة الالتزام" width="100%" />
      <br />
      <sub><strong>التحليلات وخريطة الالتزام</strong> — متابعة الأداء ومقارنة الأسابيع والمراجعة الأسبوعية</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/screenshots/desktop-export-studio-light.png" alt="معاينة وتصدير النظرة الواحدة" width="100%" />
      <br />
      <sub><strong>معاينة وتصدير النظرة الواحدة</strong> — إخفاء الأعمال الخاصة مباشرة قبل طباعة PDF</sub>
    </td>
  </tr>
</table>

<div dir="rtl">

### تجربة الموبايل (شاشات 360px فأعلى)

</div>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/screenshots/mobile-now-dark.png" alt="شاشة الآن على الموبايل" width="290" />
      <br />
      <sub><strong>شاشة «الآن»</strong> — تسجيل بيد واحدة مع عدّاد الفترة وزر «تم ما في المسجد»</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/screenshots/mobile-weekly-light.png" alt="الجدول الأسبوعي على الموبايل" width="290" />
      <br />
      <sub><strong>بطاقات الأسبوع</strong> — مراجعة 7 أيام بوضوح كامل على شاشات الموبايل</sub>
    </td>
  </tr>
</table>

---

<div dir="rtl">

## التحميل والتثبيت

تُنشر النسخ الجاهزة والموقَّعة تلقائيًا على **[صفحة الإصدارات (GitHub Releases)](https://github.com/AhmedYasser332/Mohasba/releases/latest)**:

| المنصة | الملف المتاح | أبرز المزايا |
|---|---|---|
| **الويب (PWA)** | أي متصفح حديث | يعمل كتطبيق مثبّت بدون إنترنت مع إشعارات Web Push |
| **ويندوز (Windows)** | `.exe` (NSIS) | تطبيق Tauri v2 خفيف، أيقونة System Tray، 4 اختصارات عالمية، وضع نافذة عائمة سريعة (`Ctrl+Alt+N`)، وتحديث تلقائي موقّع |
| **لينكس (Linux)** | `.AppImage` · `.deb` · **Nix Flake** | تطبيق أصلي + حزمة Nix رسمية (`nix run github:AhmedYasser332/Mohasba`) |
| **ماك (macOS)** | `.dmg` | تطبيق أصلي مع حفظ الجلسة في Keychain النظام |
| **أندرويد (Android)** | `.apk` (نسختا `github` و `play`) | ويدجت شاشة رئيسية تفاعلي (`4×2` و `2×2`)، تنبيهات تعمل بدون إنترنت وبعد إعادة التشغيل، وتحديث داخلي آمن بـ SHA-256 |

<details>
<summary><strong>ملاحظات التشغيل الأول (ويندوز / ماك / لينكس Nix)</strong></summary>

- **ويندوز:** لأن التطبيق مفتوح المصدر وموزّع بدون شهادة توقيع مدفوعة، قد يظهر تحذير SmartScreen في أول تشغيل فقط — اضغط **More info** ثم **Run anyway** (بينما التحديثات الداخلية موقّعة تشفيريًا بـ Ed25519).
- **ماك:** في حال ظهور رسالة Gatekeeper عند أول فتح، نفّذ الأمر `xattr -cr /Applications/Mohasba.app` أو اضغط بزر الفأرة الأيمن واختر **Open**.
- **لينكس:** يُنصح بـ `.AppImage` للحصول على التحديث التلقائي، أو التشغيل المباشر عبر Nix:
  ```bash
  nix run github:AhmedYasser332/Mohasba
  ```

</details>

---

## التشغيل والاستضافة الذاتية السريعة

</div>

```bash
git clone https://github.com/AhmedYasser332/Mohasba.git
cd Mohasba
cp .env.example .env && chmod 600 .env
# أضف الإعدادات السرية في .env ثم شغّل قاعدة البيانات والتطبيق:
docker compose -p mohasba-prod -f docker-compose.yml -f docker-compose.selfhost-db.yml up -d --build
COMPOSE_PROJECT_NAME=mohasba-prod ./scripts/apply-migration.sh
```

<div dir="rtl">

- **دليل الاستضافة الذاتية والتشغيل الكامل** (PostgreSQL 17 + PostgREST، أو Supabase Cloud، والـ 21 migration، والمتغيرات البيئية، والنسخ الاحتياطي المشفّر على Google Drive): **[`docs/SELF-HOSTING.md`](docs/SELF-HOSTING.md)**
- **دليل التطوير وبناء نسخ الديسكتوب والأندرويد والـ Fork**: **[`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md)**

---

## خارطة الطريق

- ✅ **`v2.3` – `v2.4`**: تطبيق الديسكتوب (`Tauri v2`) وتطبيق الأندرويد (`Capacitor 8`) مع الويدجت التفاعلي والتنبيهات المتزامنة.
- ✅ **`v2.5`**: المزامنة اللحظية (SSE + FCM الصامت)، بداية اليوم من المغرب، حزمة Nix، والاستضافة الذاتية الكاملة لـ PostgreSQL 17 + PostgREST والنسخ الاحتياطي المشفّر.
- ✅ **`v2.6`**: التحليلات المطوّرة، المراجعة الأسبوعية، **معاينة وتصدير النظرة الواحدة**، الاستيراد الذكي بمساعدة الذكاء الاصطناعي، نظام البلاغات المتكامل، وتحسينات الموبايل.
- 🔜 **`v2.7`**: **المتابعة الخاصة للأوراد** و**تحديات الأصحاب الهادئة**.

---

## الرخصة

مرخّص بموجب [رخصة MIT](LICENSE).

</div>
