# Deployment

The React/Vite frontend and Express API are deployed as separate services.

## 1. Deploy the Express API

The included `render.yaml` is for Render. Create a new Web Service from this repository, or use the Blueprint flow so it reads that file.

Settings:

- Runtime: Node
- Build command: `npm install`
- Start command: `npm run server`
- Health URL: `/api/employees`

Set these backend environment variables:

- `NODE_ENV=production`
- `AUTH_SECRET` to a long random value used to sign login sessions
- `VERCEL_FRONTEND_URL=https://YOUR-APP.vercel.app`
- `CORS_ORIGINS=https://YOUR-APP.vercel.app` (optional; comma-separated additional origins)

The service must provide a persistent disk mounted at the `server` directory. `sql.js` stores `server/office-ledger.sqlite` as a local file. Without persistent storage, a redeploy, restart, or scale event can erase employees and bills. For production scale, replace this adapter with a managed PostgreSQL or hosted SQLite-compatible database.

After deployment, verify:

```text
https://YOUR-API.onrender.com/api/employees
https://YOUR-API.onrender.com/api/bills
https://YOUR-API.onrender.com/api/summary/monthly?month=2026-08
```

## 2. Deploy the Vite frontend to Vercel

Import the same repository into Vercel with:

- Framework preset: Vite
- Build command: `npm run build`
- Output directory: `dist`
- Install command: `npm install`

Set this Vercel environment variable for Preview and Production:

```text
VITE_API_URL=https://YOUR-API.onrender.com
```

Redeploy after setting the variable. The frontend calls the API as `${VITE_API_URL}/api/...`; it does not rely on Vercel rewrites or a Vercel `/api` function.

## 3. Local development

Run both services from the repository root:

```powershell
npm run dev
```

Without `VITE_API_URL`, Vite uses `http://localhost:3001`. The backend allows `http://localhost:5173` by default.

## API routes

The separate Express service exposes:

- `GET/POST /api/employees`
- `DELETE /api/employees/:id`
- `GET/POST /api/bills`
- `GET /api/bills/:id`
- `GET /api/summary/monthly`
