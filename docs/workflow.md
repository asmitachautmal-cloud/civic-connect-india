# Application workflow

## Citizen complaint

1. The citizen selects the reporting flow and uploads a JPG, PNG, or WEBP photo (up to 8 MB) or enters the issue manually.
2. The report route compresses the image in the browser and asks the Gemini server function for issue details when `GEMINI_API_KEY` is configured.
3. The citizen reviews and edits the title, description, category, severity, urgency, visible details, and department suggestion.
4. Local authenticity checks inspect available metadata and compare perceptual hashes. Gemini can also assess whether the image appears relevant to the complaint.
5. The citizen selects or confirms the location. The app compares active nearby complaints using location, category, description similarity, and image similarity.
6. Strong matches are routed to the existing complaint and support action. Potential matches are shown for citizen review. The final submission handler checks again before saving.
7. New reports, their status history, evidence references, AI analysis, notifications, and emergency escalation (when applicable) are stored using SQLite server functions.

## Existing complaint support

Support is a separate `community_support` record tied to a complaint and the current prototype user. SQLite rejects a second support record for the same pair and updates the original complaint's `support_count`; it does not create or modify a complaint. Support counts feed the explainable priority calculation.

## Authority handling and resolution

1. Active reports appear in the authority action queue with priority, support counts, and available image-integrity evidence.
2. An authority user can assign a department, start work, add progress evidence, and submit before/after resolution evidence.
3. The resolution evidence can be assessed through Gemini. The complaint then enters citizen verification.
4. The citizen can accept the resolution or reopen the report with a reason and optional evidence. Status changes are recorded in `status_history`; notifications and escalations are created by the corresponding workflows.

## Status lifecycle

The app uses these status values in its complaint flows:

`SUBMITTED` → `AI_VERIFIED` → `ASSIGNED` → `IN_PROGRESS` → `RESOLUTION_SUBMITTED` → `CITIZEN_VERIFICATION` → `RESOLVED`

Reports can also enter `REOPENED` or `ESCALATED` where applicable. Not every status is a required step for every report.

## City Health Score

The citizen dashboard reads city complaint records and computes a 0–100 score. Active complaints reduce the score according to severity, emergency risk, age, and whether work is underway. Resolved reports do not add active burden. The displayed score is therefore a transparent heuristic over current records, not a separate AI model response.
