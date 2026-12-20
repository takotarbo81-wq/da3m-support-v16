# Da3m Support V16 — Ticket AI + MongoDB

نسخة مطورة من Da3m Support بدون MongoDB وبدون Dashboard.

## 🤖 AI متعدد المزودين
ترتيب الـFallback:
1. Gemini
2. OpenAI
3. Groq

إذا فشل مزود أو وصل Rate Limit / Quota، ينتقل البوت تلقائيًا للمزود التالي بدون إظهار تفاصيل الـAPI للمستخدم.

## 🌍 جودة الردود
- ردود جدية ومباشرة.
- دعم العربية والإنجليزية واللغات الأجنبية.
- Memory للتذاكر.
- Knowledge Base لكل سيرفر.
- منع اختراع معلومات السيرفر.
- لا يطلب وكيلًا في AI Chat العادي.
- التحويل للوكيل يعمل داخل التذاكر فقط.

## 🏠 Server AI Assistant
الأمر:
`/server-analyze`

يعرض معلومات أساسية عن السيرفر واقتراحات لتحسين إعدادات الدعم.

كما أن AI Chat يستطيع استخدام معلومات السيرفر المتاحة له لمساعدة الأعضاء، مثل معرفة قناة التذاكر والقنوات والرتب ذات الصلة.

## 🎫 Tickets
- `/setup`
- `/ai-ticket`
- `/ai-chat`
- `/ai-category`
- `/ai-agent-role`
- Memory
- تحويل لوكيل
- تقييم 1–5
- Logs
- Transcripts HTML

## 🧠 Knowledge Base
- `/ai-knowledge-add`
- `/ai-knowledge-list`
- `/ai-knowledge-remove`
- `/ai-memory-clear`

## 🛡️ Repeated Message Anti-Spam
النظام لا يعتمد فقط على عدد الرسائل.
يكتشف تكرار نفس الرسالة/الكلمة خلال فترة قصيرة.

السلوك:
1. أول اكتشاف واضح → تحذير.
2. إذا استمر التكرار → Timeout لمدة ساعة.
3. يتم تسجيل الحالة في Logs.

الإعدادات الافتراضية:
- 3 تكرارات
- خلال 10 ثوانٍ
- Timeout = 60 دقيقة

> يحتاج البوت صلاحية Moderate Members، ويجب أن تكون رتبة البوت أعلى من رتبة العضو.

## 📑 Transcripts
عند إغلاق التكت:
- يتم جمع الرسائل.
- إنشاء HTML Transcript.
- إرسال الملف إلى قناة Logs.
- بعدها يتم حذف التكت بعد دقيقة.

## ⚙️ التخزين
- يدعم البوت MongoDB كطبقة تخزين دائمة اختيارية.
- إذا وضعت `MONGODB_URI`، تتم مزامنة إعدادات السيرفرات وقاعدة المعرفة وذاكرة التذاكر والـReports وStaff Stats تلقائيًا.
- إذا لم تضع MongoDB أو تعذر الاتصال، يستمر البوت باستخدام `data/*.json` كـFallback بدون تعطيل الميزات.
- المتغيرات:
  - `MONGODB_URI` = رابط اتصال MongoDB
  - `MONGODB_DB` = اسم قاعدة البيانات (الافتراضي `da3m_support`)

> لا تشارك رابط MongoDB إذا كان يحتوي على اسم مستخدم أو كلمة مرور.

## 🚀 التشغيل
Node.js 20+.

```bash
npm install
npm start
```

ضع المتغيرات في Environment Variables أو `.env` حسب منصة الاستضافة.

لا تشارك:
- DISCORD_TOKEN
- GEMINI_API_KEY
- OPENAI_API_KEY
- GROQ_API_KEY

## 🔗 دعوة البوت
استخدم OAuth2 من Discord Developer Portal مع:
- `bot`
- `applications.commands`

ويحتاج البوت صلاحياته المطلوبة مثل View Channels, Send Messages, Manage Channels, Read Message History, Attach Files وModerate Members حسب المميزات التي تريد تفعيلها.

## 🚨 Complaints
داخل التكت اكتب `شكوى` أو `بلاغ`، وسيظهر نموذج. حدد قناة الإدارة عبر `/report-channel`. الإدارة فقط تستطيع اختيار Timeout/Kick/Ban/رفض، والبوت لا يعاقب تلقائيًا عند تقديم البلاغ.


## V7 Command Sync
- Uses the logged-in bot application ID (`client.user.id`) instead of relying on a possibly stale CLIENT_ID.
- Clears old global commands for this exact application.
- Bulk-overwrites guild commands with the complete command list, preventing duplicate command copies.
- No command definitions are removed from the project.


## Da3m Support V8 - إضافات جديدة

تمت إضافة مميزات جديدة فوق V7 بدون حذف الأوامر القديمة:
- 📩 AI في الخاص DM مع نفس نظام Gemini → OpenAI → Groq.
- 🎛️ `/control-panel` لوحة تحكم داخل Discord.
- 📊 `/staff-stats` إحصائيات فريق الدعم.
- 🏆 Staff Points عند استلام التذاكر وبعض التقييمات.
- 🙋 زر استلام التذكرة.
- 🎫 أولوية التذكرة: Low / Normal / High / Urgent.
- 🏷️ Tags للتذاكر.
- 🌐 `/language` للعربية وEnglish.
- 📩 `/dm-ai` لتفعيل/تعطيل DM AI حسب إعداد السيرفر الجديد.
- كل أوامر V7 الأصلية محفوظة.

ملاحظة: `/dm-ai` يتحكم بتفعيل DM AI العام للبوت لأن الرسائل الخاصة لا ترتبط بسيرفر محدد.


## Owner-only controls
Set `OWNER_ID` in `.env` to your Discord user ID. Only that exact Discord account can use `/control-panel`, `/dm-ai`, and their Control Center buttons. No new command is added.

## Da3m System additions
The existing V16 features are preserved. Added utility/moderation systems:
- `/lock` and `/unlock` for the current text channel
- `/slowmode` for channel rate limits
- `/clear` for bulk message cleanup
- `/serverinfo` and `/userinfo`
- `/set-welcome` for a welcome channel/message (`{user}` and `{server}` placeholders)
- `/set-autorole` for automatic member roles
- `/level` and `/leaderboard` for per-server XP/levels

These settings are stored with the existing guild settings and continue to sync through the existing MongoDB layer when configured.


## 🌐 Web Dashboard API (V16.1)
البوت يشغّل الآن REST API آمنًا يستخدمه موقع DA3M SUPPORT.

- فعّله بوضع `DASHBOARD_API_KEY` (24 حرفًا على الأقل) في المتغيرات؛ بدونه يبقى الـ API متوقفًا والبوت يعمل كالسابق.
- يستمع على `PORT` (الافتراضي 3000).
- كل طلب يحتاج `Authorization: Bearer <DASHBOARD_API_KEY>`، والبوت يتحقق بنفسه من صلاحية المستخدم (Manage Server / Administrator) ومن `OWNER_ID` للوحة المالك.
- البيانات الجديدة (سجل التذاكر، إحصائيات AI، سجل العمليات، الإعدادات العامة) تُحفظ في `data/dashboard.json` ومجموعة MongoDB `dashboard`.
- الملفات الجديدة: `dashboard-api.js`، `dashboard-store.js`، `test-api.js` (`npm test`).
- صفحة «الأوامر» في اللوحة تفعّل أو تعطّل أي أمر لكل سيرفر (`disabledCommands` ضمن إعدادات السيرفر). الأمر المعطّل يرفضه البوت نفسه برسالة خاصة؛ `/control-panel` و `/dm-ai` لا يمكن تعطيلهما.
