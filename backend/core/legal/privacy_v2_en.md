# Privacy Policy — WilloBarber

**Version:** v2
**Last updated:** 23 December 2026

## 1. Data controller

WilloBarber, operated by Randy Masamba, barbershop located at Rue Auguste Van Zande 78, 1082 Berchem-Sainte-Agathe (Belgium), is the controller of the personal data collected through the WilloBarber mobile app and website, in accordance with Regulation (EU) 2016/679 (GDPR) and the Belgian Act of 30 July 2018 on the protection of natural persons with regard to the processing of personal data.

**Company registration (BCE):** {{SALON_BCE}}
**VAT number:** {{SALON_VAT_NUMBER}}
**Contact:** privacy@willobarber.be

## 2. Data collected

While you use the app and website, WilloBarber collects and processes the following data:

- **Identification data:** first name, last name, email address, phone number, hashed password, preferred language (FR/NL/EN).
- **Account and service data:** appointment history, services booked, selected barber, personal notes, declared allergies (optional field), profile picture (optional).
- **Payment data:** handled exclusively by Stripe (our payment provider); WilloBarber does not store card numbers, only a technical Stripe identifier used for refunds when needed.
- **Loyalty data:** points balance, tier (bronze/silver/gold/platinum), personal referral code, referrals made.
- **Location data:** one-shot GPS coordinates captured when using the QR check-in at the salon entrance, to verify your physical presence on-site (~100 m radius). No continuous tracking, no historical trail.
- **Willo chatbot interaction data:** text content of conversations, voice messages (transient audio, deleted after transcription), face photos (only if you explicitly enable the AI morphology analysis feature).
- **Technical data:** IP address, browser or app user-agent, access logs retained for security and incident response.

## 3. Purposes and legal bases

Your data is processed for the following purposes:

- **Performance of a service contract** (GDPR article 6.1.b): managing bookings, your customer account, payments, refunds, loyalty program, waitlist, QR check-in and invoices.
- **Explicit consent** (GDPR article 6.1.a), withdrawable at any time: AI morphology analysis from photos, voice transcription, optional marketing communications, non-essential cookies.
- **Legitimate interest** (GDPR article 6.1.f): service improvement, platform security, fraud prevention, abuse detection (repeated late cancellations, no-shows). You may object to these processings at any time.
- **Legal obligation** (GDPR article 6.1.c): retention of accounting and tax records for the duration required by Belgian law.

## 4. Retention periods

- **Account data and appointment history:** 5 years after the last appointment or last account activity, aligned with Belgian accounting retention requirements.
- **Accounting and tax data (invoices, payment proofs):** 7 years, in accordance with article 60 of the VAT Code and the Belgian Company Code.
- **Photos sent to the chatbot for AI analysis:** deleted from Cloudinary within 30 days; the textual analysis output is retained together with your conversation history.
- **Voice messages:** the raw audio is deleted immediately after Whisper transcription; only the transcribed text is retained.
- **Technical logs and IP addresses:** 90 days maximum, then anonymised or deleted.
- **Upon deletion request:** all personal data is erased within 30 days, except data covered by a legal retention obligation (invoices), which is pseudonymised.

## 5. Recipients and processors

WilloBarber relies on the following sub-processors, each under a data processing agreement compliant with GDPR article 28:

- **Stripe Payments Europe Ltd** (Ireland, EU) — payment and refund processing.
- **Anthropic PBC** (United States) — hosting of the Claude model used by the Willo chatbot and the AI morphology analysis.
- **OpenAI OpCo LLC** (United States) — Whisper transcription service for chatbot voice messages.
- **Cloudinary Ltd** (Israel / United States) — storage and transformation of profile pictures and photos sent to the chatbot for AI analysis.
- **SendGrid / Twilio Inc.** (United States) — transactional email (confirmations, reminders) and SMS reminders.
- **Railway Corp.** (United States) — hosting of the backend servers and PostgreSQL database.
- **Netlify Inc.** (United States) — hosting of the website.

None of these sub-processors resells your data. Each one only accesses the data strictly necessary to carry out its mission.

## 6. Transfers outside the European Union

Some sub-processors (Anthropic, OpenAI, Cloudinary, SendGrid, Twilio, Railway, Netlify) are established outside the European Economic Area, mainly in the United States. These transfers are governed by the **Standard Contractual Clauses** (SCC) adopted by the European Commission (decision 2021/914), which provide an adequate level of protection within the meaning of GDPR article 46. Where available, we also prefer the **EU-US Data Privacy Framework** for certified sub-processors.

## 7. User rights

In accordance with GDPR articles 15 to 22, you are entitled at any time to:

- **Right of access** to your personal data.
- **Right to rectification** of inaccurate data.
- **Right to erasure** ("right to be forgotten"), except for data subject to a legal retention obligation.
- **Right to data portability** in a structured, machine-readable format.
- **Right to object** to processing based on legitimate interest.
- **Right to restriction** of processing in specific cases.
- **Right to withdraw consent** at any time, without affecting the lawfulness of prior processing.

You can exercise these rights directly from the "My Profile" screen of the app (features "Delete my account" and "My data") or by email to **privacy@willobarber.be**. We will reply within one month.

## 8. Cookies and trackers

The WilloBarber website uses the following cookies:

- **Strictly necessary cookies** (session, language preference, consent): exempt from consent under article 129 of the Belgian "Electronic Communications" Act.
- **Non-essential analytics cookies:** none at this time. Should we deploy any later (Plausible, self-hosted Matomo), they will require your prior consent through the cookie banner.

The mobile app does not use cookies in the classic sense, but stores JWT authentication tokens and language preferences locally. This data stays on your device.

## 9. Minors

The app is reserved to persons **aged 16 or over**. For a minor under 16, registration and use require the explicit and verifiable consent of the holder of parental authority, pursuant to GDPR article 8. If we find that an account has been created for a minor without such consent, we will immediately delete the account.

## 10. Security

WilloBarber implements the following technical and organisational measures:

- Password hashing (Argon2/bcrypt via Django).
- HTTPS/TLS 1.3 transport for all client-server communications.
- JWT authentication signed (RS256) with limited validity.
- At-rest encryption of the PostgreSQL database at Railway.
- Logging of sensitive access and log rotation.
- Strict separation of development and production environments.

In the event of a data breach likely to result in a high risk to your rights and freedoms, you will be personally notified as soon as reasonably possible in accordance with GDPR article 34, and the incident will be reported to the Data Protection Authority within 72 hours (GDPR article 33).

## 11. Supervisory authority

If you believe that the processing of your data does not comply with applicable law, you are entitled to lodge a complaint with:

**Data Protection Authority (APD/GBA)**
Rue de la Presse 35, 1000 Brussels
contact@apd-gba.be — www.dataprotectionauthority.be

## 12. Changes

This policy may be updated in the event of legal, technical or organisational changes. Any substantive amendment will be notified by email and you will have to accept the new version at your next sign-in. The last updated date appears at the top of this document.
