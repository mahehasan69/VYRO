# TiazenTalk Trust & Safety workflow

## Goals
Turn user reports into traceable investigations, proportionate enforcement, appeals, and admin decisions. Reuse the existing reports, moderation_cases, moderation_analysis, moderation_actions, appeals, and CISS AI worker.

## Case lifecycle
1. A signed-in user reports a post or profile. Store the report, reported account, and a case. Rate-limit reports and prevent self-reporting.
2. Triage gathers the report reason, details, target post/profile, relevant media, available policy context, prior confirmed warnings, and duplicate-report signals.
3. AI returns structured analysis: category, severity, confidence, context, concise evidence summary, and a recommendation. Store model/version provenance. Reports and report volume are not proof.
4. Route uncertain, high-impact, critical, context-sensitive, and account-level cases to the private admin queue.
5. Apply only the least restrictive effective action supported by evidence. Record the policy clause, evidence, actor, and timestamp.
6. Notify the affected user with a clear reason and an appeal route.
7. Appeals are reviewed independently where possible. New evidence is considered. If overturned, restore content and reverse linked restrictions/warnings. If unresolved, send to admin.
8. Every decision and state transition is append-only in the case event log.

## Enforcement rules
- No violation / insufficient evidence: dismiss the report, no strike.
- Confirmed minor violation: remove the violating content if required and issue one warning.
- Three active, confirmed warnings: trigger a seven-day temporary account suspension and send the case to admin for review. Do not count unreviewed reports or overturned warnings.
- Serious violation: immediate content protection/removal where policy requires and urgent human review for account-level suspension.
- Critical harm or credible imminent danger: use the documented emergency escalation process and preserve evidence with restricted access.
- Permanent suspension or account termination: require an explicit authorized administrator decision, except a separately documented legal/emergency process.
- Never use report count, popularity, creator size, or AI confidence alone as proof of a violation.
- Do not classify educational, medical, documentary, journalistic, artistic, or other contextual material as prohibited solely from keywords or a single visual signal.

## Appeal rules
- A user may appeal an enforcement decision and provide new context/evidence.
- While an appeal is pending, retain the case and evidence; do not erase the audit trail.
- A successful appeal restores the affected post/account state where possible and revokes the associated warning/strike.
- Appeals receive an independent AI re-review using the original report, content, available media-analysis result, and appeal explanation.
- Only a high-confidence (at least 0.97), low/medium-severity finding with material new evidence may automatically overturn a warning or content-removal decision. The system restores the post where possible, revokes the linked warning, and reverses a strike-based suspension if fewer than three active warnings remain.
- AI never automatically upholds an appeal or reverses an account-level/permanent suspension. Those cases, missing media analysis, and inconclusive reviews go to the admin queue.
- Users receive the final outcome and a plain-language explanation.

## Admin queue
Admin sees report details, reported account, target content, AI summary/confidence/severity, policy reference, prior confirmed warnings, duplicate-report indicators, timeline, and appeal history. Admin can dismiss, warn, remove content, temporarily suspend, permanently suspend, terminate, or overturn/restore, with a mandatory reason. Destructive actions require confirmation and are logged.

## Privacy and abuse resistance
- Restrict evidence to the reporter, affected user where appropriate, and authorized reviewers.
- Minimize stored copies and retention; preserve only what is needed for a fair review and legal obligations.
- Rate-limit reports, detect duplicate/coordinated reporting, and prevent reporters from using report volume to trigger punishment.
- Keep reviewer credentials and admin endpoints server-side. Do not expose private reports or internal AI prompts to ordinary users.
- Monitor false-positive rates, appeal overturn rates, review latency, and reviewer consistency.

## Implementation sequence
1. Schema and event-log foundation.
2. Report investigation and structured AI triage.
3. Private admin reports/investigation/appeal queue and enforcement APIs.
4. User-facing warning, suspension notice, and appeal center.
5. Automated tests for policy outcomes, authorization, strikes, appeal reversals, and account status.
6. Staging deployment and device QA before production.
