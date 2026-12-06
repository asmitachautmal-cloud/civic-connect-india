# Architecture

## Runtime overview

CivicSync is a React and TypeScript application built with TanStack Start. Routes live in `src/routes/`; TanStack Router generates `src/routeTree.gen.ts`. Shared civic UI lives in `src/components/civic/`, while domain and server-function code lives in `src/lib/`.

```mermaid
flowchart TD
  Citizen["Citizen or authority browser"] --> Routes["TanStack Start routes and React components"]
  Routes --> CivicFns["civic-data.functions.ts"]
  CivicFns --> SQLiteServer["sqlite.server.ts · DatabaseSync"]
  SQLiteServer --> DB["data/civicsync.sqlite"]
  SQLiteServer --> Files["local_files table · image/audio BLOBs"]
  Routes --> AIFns["ai.functions.ts · server-side functions"]
  AIFns --> Gemini["Google Gemini API"]
  Routes --> Forensics["image-forensics.ts · metadata and perceptual hash"]
  Routes --> Map["CivicMap / React Leaflet"]
  Map --> Tiles["OpenStreetMap tiles"]
```

## Data access

- `src/lib/civic-data.functions.ts` exposes TanStack Start server functions for listing, creating, updating, and deleting records, rewards, and local files.
- `src/lib/sqlite.server.ts` opens `CIVICSYNC_SQLITE_PATH` or defaults to `data/civicsync.sqlite`. It creates the local tables on startup and stores record fields in JSON payloads with IDs and timestamps in SQLite columns.
- Evidence bytes are saved in the `local_files` table. Complaint image and audio references are stored in civic records and resolved through server functions.
- Related record IDs link complaints to images, status history, support, assignments, analyses, notifications, escalations, and resolution evidence. The current implementation does not define a versioned migration system.
- Community support is stored as separate records. The SQLite write path serializes support changes and rejects repeat support for the same complaint and prototype user. Complaint support counts are updated with those writes.

## AI and image checks

- `src/lib/ai.functions.ts` makes Gemini API requests from server functions using `GEMINI_API_KEY`. The key is not read by browser code.
- The report route sends the image for issue analysis and later emergency assessment. The authority resolution flow can request a before/after assessment.
- `src/lib/image-forensics.ts` performs local metadata and perceptual-hash checks and can compare uploaded evidence with previously stored complaint images. Gemini integrity assessment supplements these checks; neither path proves authenticity.
- If Gemini is not configured, the report flow explains that AI analysis is unavailable and permits manual entry where supported.

## UI and map

- `src/routes/` contains the landing page, portal selection, citizen flows, and authority flows.
- `src/components/civic/` contains the shared map, stored-image display, badges, assistant, and City Health Score.
- The map uses React Leaflet and OpenStreetMap tiles. Internet access is needed for map tiles.
- The City Health Score is computed from stored reports using severity, AI-assessed urgency, age, and work-progress signals. It is a local heuristic, not a Gemini-generated score.

## Authentication and deployment limits

`src/lib/auth.tsx` uses a local-storage portal selector with prototype citizen and authority identities. It is not real authentication or an authorization boundary. Do not deploy the current data model for sensitive multi-user use.

The Vite/Nitro configuration uses a Vercel preset, but the database and evidence files are local SQLite files. Typical serverless instances have ephemeral, isolated filesystems, so a hosted production deployment needs durable shared persistence and real access control.
