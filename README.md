# CloudOps Pulse

A MERN-based DevOps deployment and incident-management MVP. Deployments and
rollbacks are in-process simulations; they do not execute real cloud, AWS, or
Kubernetes operations.

## Problem statement and objectives

Small engineering teams often lack a single lightweight workspace to track
service health status, deployment history, rollbacks, incident triage, and
audit logs together without standing up full CI/CD and observability stacks.

CloudOps Pulse provides an end-to-end MVP that demonstrates:

- Structured service cataloging with manually maintained health status.
- Safe simulated deployment execution with atomic per-service reservations,
  rollback history preservation, and crash/restart recovery.
- A strict incident management lifecycle (`open → acknowledged → resolved`)
  with mandatory resolution notes.
- Durable activity auditing with MongoDB transactions when supported and a
  recoverable outbox fallback on standalone MongoDB.
- Date-bounded dashboard analytics over real persisted records.

## Technology stack

- **Database:** MongoDB (local or MongoDB Atlas) with Mongoose `9.13.6`
- **Backend:** Node.js (`>=20.19.0`), Express `4`, Helmet, CORS, dotenv
- **Frontend:** React `19`, Vite `6`, CSS design system (no external UI library)
- **Bundler compatibility:** `@rollup/wasm-node` npm override (`4.71.1`) for
  environments where Windows Application Control blocks native Rollup binaries
- **Testing:** Node.js built-in test runner (`node --test`) and built-in `fetch`

## Architecture overview

The backend and frontend are separate npm packages communicating over a
versioned REST API (`/api/v1`) with consistent `{ data }` and
`{ error: { code, message, details? } }` JSON envelopes.

```text
cloudops-pulse/
├── backend/
│   ├── src/
│   │   ├── app.js                    # Express app factory, middleware, route mounts
│   │   ├── server.js                 # DB connect, startup recovery, graceful shutdown
│   │   ├── config/                   # Env validation & MongoDB transaction detection
│   │   ├── middleware/               # Validation, 404, centralized error handler
│   │   ├── utils/                    # ApiError, asyncHandler, shared UTC date/query helpers
│   │   └── modules/
│   │       ├── services/             # Service model, validation, controller, service, routes
│   │       ├── deployments/          # Simulated deployment lifecycle, rollback & recovery
│   │       ├── incidents/            # Incident lifecycle & transactional service coordination
│   │       ├── dashboard/            # UTC-bounded MongoDB aggregation analytics
│   │       └── activity/             # ActivityLog model, outbox helpers & query API
│   └── test/                         # Unit, HTTP, and opt-in MongoDB integration tests
└── frontend/
    └── src/
        ├── api/                      # Fetch API client & endpoint wrappers
        ├── app/                      # Root app shell & client-side routing (with 404 view)
        ├── components/               # Layout, Modal, Pagination, StatusBadge, AsyncState, ErrorBoundary
        ├── features/                 # Dashboard, Services, Deployments, Incidents, Activity pages
        ├── hooks/                    # useAsync (AbortController + silent background refresh)
        ├── styles/                   # Global responsive CSS & focus styles
        └── utils/                    # Formatting, query building, URL validation helpers
```

## API route summary

All API routes are mounted under `/api/v1`:

| Endpoint | Methods | Purpose |
| --- | --- | --- |
| `/api/v1/health` | `GET` | API and MongoDB connection readiness (`200` / `503`) |
| `/api/v1/services` | `GET`, `POST` | List services (search, environment, status, pagination) and create service |
| `/api/v1/services/:serviceId` | `GET`, `PATCH`, `DELETE` | Fetch, edit/update manual health, or soft-delete service (`409` if active deployment or referenced) |
| `/api/v1/deployments` | `GET`, `POST` | List deployments (service, status, type, pagination) and start simulated deployment (`202`) |
| `/api/v1/deployments/:deploymentId` | `GET` | Fetch deployment details and chronological `stageEvents` timeline |
| `/api/v1/deployments/:deploymentId/rollback` | `POST` | Start simulated rollback to captured `previousVersion` (`202`; preserves original record) |
| `/api/v1/incidents` | `GET`, `POST` | List incidents (status, severity, service, `?serviceId=` unassigned, UTC dates, pagination) and create incident |
| `/api/v1/incidents/:incidentId` | `GET`, `PATCH` | Fetch or edit an open/acknowledged incident (`409 INCIDENT_RESOLVED` after resolution) |
| `/api/v1/incidents/:incidentId/acknowledge` | `POST` | Transition `open → acknowledged` |
| `/api/v1/incidents/:incidentId/resolve` | `POST` | Transition `acknowledged → resolved` (requires non-empty `resolution` note) |
| `/api/v1/dashboard/summary` | `GET` | Service health snapshot, active incidents snapshot, UTC-bounded deployment outcomes, latest 10 activity events |
| `/api/v1/activity` | `GET` | Paginated audit history (entityType, entityId, action, UTC `from`/`to`) |

## Requirements

- **Node.js `>=20.19.0`** (required by Mongoose `9.13.6`)
- **npm**
- **MongoDB** running locally or a **MongoDB Atlas** cluster URI

The backend and frontend have separate package manifests; install and run each
from its own directory in a separate terminal.

## Environment configuration

### Backend (`backend/.env`)

Copy `backend/.env.example` to `backend/.env` and configure:

```env
MONGODB_URI=mongodb://127.0.0.1:27017/cloudops-pulse
PORT=5000
CLIENT_ORIGIN=http://localhost:5173
JSON_BODY_LIMIT=100kb
SIMULATION_STAGE_DELAY_MS=1000
```

- `SIMULATION_STAGE_DELAY_MS` controls each simulated lifecycle stage delay
  (default `1000` ms).
- `CLIENT_ORIGIN` must match the frontend origin used in development or
  production when calling the API across origins.

#### MongoDB Atlas setup

1. Create a free/dev Atlas cluster and a dedicated database user with
   read/write access to your application database.
2. Allowlist your development IP address under **Network Access**.
3. Copy the driver connection string from **Connect → Drivers** and set it as
   `MONGODB_URI` inside your local `backend/.env` (never commit `.env` or paste
   credentials into `.env.example`).
4. Atlas replica sets support multi-document transactions automatically, which
   enables full service-linked incident coordination and atomic activity writes.

### Frontend (`frontend/.env`)

Copy `frontend/.env.example` to `frontend/.env` only if you need to override
defaults:

```env
VITE_API_BASE_URL=/api/v1
# VITE_ENVIRONMENT_LABEL=Development
```

In development, the Vite dev server proxies `/api` to `http://localhost:5000`.
For production builds, set `VITE_API_BASE_URL` to your deployed backend URL or
route `/api` through a reverse proxy.

## Local setup and startup

1. In `backend/`, install dependencies and start the API:

   ```bash
   cd backend
   npm install
   npm run dev
   ```

   *(Use `npm start` to run without watch mode.)*

2. In a second terminal, in `frontend/`, install dependencies and start Vite:

   ```bash
   cd frontend
   npm install
   npm run dev
   ```

3. Open `http://localhost:5173`. Check API and database readiness at
   `http://localhost:5000/api/v1/health`.

## Rollup WebAssembly override (`@rollup/wasm-node`)

`frontend/package.json` includes an npm override pinning Vite's Rollup
dependency to the official platform-independent WebAssembly package:

```json
"overrides": {
  "vite": {
    "rollup": "npm:@rollup/wasm-node@4.71.1"
  }
}
```

On Windows systems where Application Control / Smart App Control blocks native
`.node` addons (`@rollup/rollup-win32-x64-msvc`), standard Vite fails with
`ERR_DLOPEN_FAILED`. Using `@rollup/wasm-node` keeps `vite dev` and
`vite build` working reproducibly across machines without disabling security
controls. Always install with `frontend/package-lock.json` (`npm install` or
`npm ci`) so the override is preserved.

## Frontend production build

From `frontend/`:

```bash
npm run build
npm run preview
```

Build output is generated in `frontend/dist/` (ignored by Git).

## Dashboard and date-range behavior

Dashboard, Incidents, and Activity share a unified UTC date-range normalizer:

- Date-only `from=YYYY-MM-DD` resolves to the **start** of that UTC calendar
  day (`00:00:00.000Z`).
- Date-only `to=YYYY-MM-DD` resolves to the **end** of that UTC calendar day
  (`23:59:59.999Z`).
- Full ISO-8601 timestamps preserve their exact supplied instant.
- Invalid calendar dates (such as `2026-02-31`), repeated parameters, and
  reversed ranges (`from > to`) return `400 VALIDATION_ERROR`.

For `GET /api/v1/dashboard/summary`:

- Default range is **30 UTC calendar days** ending on the current UTC day
  (maximum allowed range: **90 days**).
- **Services** and **active incidents** are current point-in-time snapshots.
- **Deployment outcomes** count completed deployments (`succeeded`/`failed`,
  standard and rollback once each) by `finishedAt` within the selected range.
- **Recent activity** shows the latest 10 global events (not restricted to the
  selected date range).

## Verify the workflows

Backend tests use Node's built-in test runner. From `backend/`, run:

```bash
npm test
```

- **Unit and HTTP tests** run without a live database.
- **MongoDB integration tests** (`*.integration.test.js`) are skipped unless
  `MONGODB_TEST_URI` is set to a **disposable database whose name contains
  `test`**. Those tests create and clean up their own fixtures.

Example (PowerShell):

```powershell
$env:MONGODB_TEST_URI="mongodb+srv://<user>:<password>@<cluster>/cloudops_pulse_test?retryWrites=true&w=majority"
node --test test/date-range.integration.test.js
Remove-Item Env:MONGODB_TEST_URI
```

For a manual browser smoke test:

1. Create a service and change its health status to `degraded`, then `down`,
   then `healthy`. Confirm the dashboard reflects the manually maintained
   status and Activity shows the changes.
2. Start a simulated deployment with a successful outcome. Observe its
   lifecycle and confirm the service's current and previous versions update
   only when it succeeds.
3. Start another deployment for the same service while one is active. The
   second request should be rejected as already in progress (`409`). Try a
   simulated failure and confirm service versions remain unchanged.
4. Roll back a successful deployment. Confirm a new rollback record targets
   that deployment's captured previous version and the original deployment
   remains in history. Try a failed rollback and confirm service versions do
   not change.
5. Create an incident (or leave it unassigned), edit it, acknowledge it, and
   resolve it with a resolution note. Confirm the dashboard's active-incident
   totals and Activity history update.
6. Refresh Dashboard, Deployments, Incidents, and Activity. Confirm the
   dashboard counts completed outcomes in the selected UTC date range and
   shows recent events.

The automated integration suite covers concurrent deployment requests, failed
deployments, successful and failed rollbacks, interrupted deployment recovery,
incident lifecycle transitions, service-deletion write-skew coordination,
dashboard aggregation, UTC date-only bounds, and activity history. No
automated frontend test runner is configured.

## MVP boundaries and limitations

- **Manual service health:** Service health (`healthy`, `degraded`, `down`) is
  manually maintained. The app does not monitor infrastructure or infer health
  from deployments.
- **Simulated execution:** Deployment and rollback execution are simulated in
  one API process. Reservations prevent concurrent deployments per service;
  startup recovery marks interrupted operations failed (or finishes intended
  successes) and releases reservations. Graceful shutdown aborts active
  simulation timers cleanly before closing MongoDB.
- **Single-instance assumption:** No distributed worker coordination or real
  cloud-provider, AWS, or Kubernetes integration is included.
- **Transactions and standalone MongoDB:** The API detects transaction support
  on connect. Activity persistence uses transactions when supported and a
  durable `pendingActivity` outbox fallback on standalone MongoDB (returning
  `503 ACTIVITY_PENDING` if an activity write cannot be persisted yet, while
  keeping read endpoints available). **Service-linked incident creation and
  relinking fail closed with `503 TRANSACTIONS_REQUIRED` on standalone MongoDB**
  to prevent write skew against concurrent service soft deletion; unassigned
  incidents remain supported.
- **No authentication or RBAC:** Authentication, role-based access control, and
  organizational/department permissions are intentionally deferred. Do not
  expose this MVP to untrusted networks or use it to manage production systems.
- **Intentional `?serviceId=` contract on Incidents:** Passing an empty
  `?serviceId=` query parameter on `GET /api/v1/incidents` intentionally filters
  unassigned incidents (`serviceId: null`).
- **Delete protection:** Services with active deployments return
  `409 DEPLOYMENT_IN_PROGRESS`; services referenced by historical deployments
  or incidents return `409 SERVICE_IN_USE` to preserve audit history.
- **No automated frontend test suite:** Frontend verification relies on the
  production Vite build, JSX/import checks, and manual browser testing.

## Future improvements

- Add automated frontend component and end-to-end tests (Vitest, Testing
  Library, Playwright).
- Add authentication, RBAC, and team/environment scoping.
- Integrate real CI/CD webhooks and infrastructure health probes instead of
  simulated runs and manual status updates.
- Add structured request logging, metrics export, and alerting channels.
- Support optional service archival/export workflows and historical
  deployment comparison views.
