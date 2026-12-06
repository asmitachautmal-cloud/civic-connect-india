# CivicPulse
<p align="center">
  <img src="screenshots/civicpulse-opening-banner.png" width="100%" alt="CivicPulse - Opening Banner"/>
</p>

<p align="center">
  <strong>AI-Powered Civic Engagement & Issue Resolution Platform</strong>
</p>

<p align="center">
  Building cleaner, safer and more accountable communities together.
</p>

---

## Problem

Civic issues can be difficult to report, route, and follow. Residents may not know which department handles an issue, while authorities need location, severity, evidence, and public concern in one place.

## Solution

CivicSync brings citizen reports and authority actions into a shared workflow. Image analysis can help draft issue details, reports can be tracked through resolution and citizen verification, and community support helps surface public concern.

## Features

### Implemented

- **AI-assisted complaint analysis:** Gemini can inspect an uploaded image and suggest issue details, category, severity, urgency, and department. Citizens can review and edit the result. Manual reporting remains available when AI is not configured or unavailable.
- **Image integrity and authenticity signals:** The app combines image metadata and perceptual-hash checks with Gemini’s assessment of whether evidence appears relevant to the complaint. These are review signals, not definitive forensic proof.
- **Duplicate detection and support:** The report flow compares nearby, unresolved reports using category, text, and available image similarity. When final submission finds a strong duplicate match, CivicSync adds the citizen's support to the existing complaint and redirects them to it instead of creating a duplicate complaint. If the citizen already supports that complaint, support is not added a second time. SQLite also guards complaint insertion against strong text/location matches and exact stored-image fingerprints.
- **Community support:** Citizens can support reports in the community list and complaint details. Support records are stored separately, repeat support from the same prototype citizen identity is prevented, and counts affect priority. The same support flow is used when final submission detects a strong duplicate: CivicSync supports and redirects to the existing complaint rather than creating another complaint.
- **Complaint tracking:** Status history, notifications, evidence, and complaint details are stored in SQLite and shown in the tracking view.
- **Authority workflow:** The authority portal can route reports to departments, update progress, attach evidence, submit resolutions, and review escalations.
- **Citizen verification and reopening:** Citizens can confirm a resolution or reopen an issue with a reason and optional evidence.
- **Priority scoring:** An explainable 0–100 score uses severity, safety and urgency signals, support, report age, and reopen history.
- **AI City Health Score:** The citizen dashboard displays a 0–100 indicator computed from stored report severity, AI-assessed urgency, age, and work progress. It is a transparent heuristic over report data, not a separate Gemini-generated city assessment.
- **Map and rewards:** Reports are plotted with Leaflet, and the prototype includes CivicPoints and reward redemption flows.

### Not implemented / limitations

- **Production authentication and authorization:** Portal selection is stored in browser local storage and is not an access-control boundary. Do not use it to protect real citizen or authority data.
- **Durable production database:** SQLite is stored on the local filesystem. The current Vercel preset does not provide durable shared SQLite storage across serverless instances.
- **Automated test suite:** `package.json` currently has no test script. The repository has lint and build scripts; see [Development checks](#development-checks).
- **Production-grade forensic verification:** Image checks can flag possible issues but cannot prove that an image is authentic or manipulated.

## Screenshots


## Application Preview


## Citizen-to-authority workflow

1. A citizen uploads a photo and reviews AI suggestions, or enters details manually.
2. The citizen sets the issue location and checks for nearby reports.
3. A strong duplicate directs the citizen to support the existing complaint; otherwise, the complaint and evidence are saved in SQLite.
4. The authority queue prioritizes active reports and supports department assignment, status updates, and resolution evidence.
5. The citizen reviews the evidence, verifies the resolution, or reopens the issue.

The detailed flow is documented in [docs/workflow.md](docs/workflow.md).

## Architecture

```mermaid
flowchart LR
  UI["React UI and TanStack file routes"] --> SF["TanStack Start server functions"]
  SF --> DATA["civic-data.functions.ts"]
  DATA --> SQLITE["sqlite.server.ts · node:sqlite"]
  SQLITE --> DB["Local SQLite database and evidence BLOBs"]
  SF --> AI["ai.functions.ts · server-side Gemini calls"]
  AI --> GEMINI["Gemini API · GEMINI_API_KEY"]
  UI --> MAP["React Leaflet civic map"]
  MAP --> OSM["OpenStreetMap tiles"]
```

See [docs/architecture.md](docs/architecture.md) for component responsibilities, data flow, and deployment constraints.

## Technology stack

- React 19 and TypeScript
- TanStack Start and TanStack Router with file-based routes
- Tailwind CSS 4, Radix UI primitives, and Lucide icons
- Node.js built-in `node:sqlite` through `DatabaseSync`
- Google Gemini API for server-side image analysis and assessment
- React Leaflet and OpenStreetMap tiles
- Vite, ESLint, and Prettier

## Requirements

- Node.js **22.13.0 or newer** (`node:sqlite` is used by the server)
- npm (the repository includes `package-lock.json`)
- A Gemini API key to enable Gemini-backed features; manual complaint entry works without it

## Setup

```sh
git clone <repository-url>
cd civic-connect-india
npm ci
```

Copy `.env.example` to `.env`, then set `GEMINI_API_KEY` to your own key to enable Gemini-backed analysis. Keep `.env` private; the key is read by server code and must never be added to browser code or committed.

Start the development server:

```sh
npm run dev
```

The local database is created on first server request at `data/civicsync.sqlite`. Set `CIVICSYNC_SQLITE_PATH` to use a different writable path. Back up the database file if you need to retain prototype data. No separate database server or migration command is currently defined.

## Deploy to Vercel

The repository includes a Vercel framework setting and a Nitro Vercel preset. Import the GitHub repository into Vercel and keep the project root set to the repository root. Vercel can detect the TanStack Start build; leave the Build Command, Install Command, and Output Directory at their detected defaults. Set the project's Node.js version to **22.x** (Project Settings → General → Node.js Version), since the server uses Node's built-in `node:sqlite` module.

In Project Settings → Environment Variables, add `GEMINI_API_KEY` if you want Gemini-powered image analysis and assistant features. Manual reporting works without it. Do not prefix this secret with `VITE_`. Apply it to Production and Preview as needed, then redeploy after changing environment variables. `CIVICSYNC_SQLITE_PATH` is optional; by default Vercel uses `/tmp/civicsync.sqlite` because function deployments cannot write to the project directory.

The app should deploy and its server functions can run, but `/tmp` is temporary and isolated by function instance. Reports, rewards, and uploaded evidence can disappear or differ between instances and deployments. Use a shared durable database and object storage before relying on this deployment for persistent civic records. The current portal selector is also prototype-only and does not protect real user or authority data.

After the first deployment, open the deployment URL and check the landing page, a nested route, and a server-backed flow. This is a deployment smoke check; this repository does not include an automated test suite.

## Environment variables

| Variable | Required? | Description |
| --- | --- | --- |
| `GEMINI_API_KEY` | Required for Gemini features | Server-side Google Gemini API key. Without it, AI analysis is unavailable and the reporting flow should be completed manually. |
| `CIVICSYNC_SQLITE_PATH` | Optional | Database file path. Defaults to `./data/civicsync.sqlite` relative to the process working directory. |

See [`.env.example`](.env.example) for safe placeholders.

## Development checks

Available npm scripts:

```sh
npm run lint
npm run build
```

There is currently no test script. Report the actual result of each check when running it; do not infer a pass from successful setup alone.

## Project structure

```text
src/
  components/civic/     Shared civic UI and map components
  components/ui/        Reusable interface primitives
  hooks/                React hooks
  lib/                  AI, SQLite data access, storage, and domain logic
  routes/               TanStack Start file-based routes
docs/                   Architecture and workflow documentation
screenshots/            Genuine application screenshots (added by contributors)
public/                 Static public assets
```

The application folders follow the existing TanStack conventions; no application-code restructure was needed for this documentation update.

## Future scope

Potential next steps, not represented as implemented features:

- Add production authentication, role checks, and audit controls.
- Move persistence and evidence storage to a durable shared service for hosted deployments.
- Add schema migrations and automated unit/integration coverage.
- Evaluate health-score weights with civic domain experts and publish the scoring method.
- Add geographic filters and neighborhood-level comparisons where reliable location data is available.

## Contributors

Contributor names have not been confirmed in this repository. Add contributor names and profile links here when the project team provides them. See [CONTRIBUTING.md](CONTRIBUTING.md) for development guidance.

## License

No license is included. The repository owner should select a license before reuse or redistribution terms are stated.  
---

<div align="center">




</div>

---

## How CivicPulse Works

<p align="center">
  <img src="screenshots/civicpulse-closing-banner.png" width="100%" alt="CivicPulse - Complete Complaint Reporting and Resolution Workflow"/>
</p>
