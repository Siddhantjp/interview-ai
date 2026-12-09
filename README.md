# Interview Prep Platform

A full-stack AI-powered interview preparation platform built with React, Express, PostgreSQL, and Neo4j.

---

## Prerequisites

| Tool | Minimum Version |
|------|----------------|
| Node.js | 20.x |
| npm | 10.x |
| Docker | 24.x |
| Docker Compose | v2 |

---

## Quick Start

### 1. Clone & configure environment

```bash
git clone <repo-url>
cd interview-prep-platform

# Copy the env template and fill in your values
cp .env.example .env
# Edit .env — at minimum set GROQ_API_KEY for LLM features
```

### 2. Start the databases (Docker)

```bash
docker compose up -d
```

This spins up:
- **PostgreSQL 16 + pgvector** on port `5432`
- **Redis 7** on `6379` (job queue, rate limits)
- **MinIO** (S3-compatible file storage) on `9000`, console on `9001`
- **Neo4j 5** on ports `7474` (Browser UI) and `7687` (Bolt)

Check everything is healthy:

```bash
docker compose ps
```

Neo4j Browser UI: [http://localhost:7474](http://localhost:7474)  
Default credentials: `neo4j` / `interview_neo4j_pass`

### 3. Install, migrate & start the backend

```bash
cd backend
npm install
npm run migrate        # applies SQL migrations (safe to re-run; baseline is idempotent)
npm run dev            # API on http://localhost:3000
npm run worker:dev     # optional: background worker (needs QUEUE_MODE=redis + Redis)
npm test               # unit + integration tests (self-contained: uses an embedded Postgres)
```

Health check: [http://localhost:3000/api/health](http://localhost:3000/api/health)

Authentication: all `/api/*` routes except `/api/health` and `/api/auth/*` require
`Authorization: Bearer <access token>`. Sessions use a short-lived access token plus a
rotating `httpOnly` refresh cookie. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### 4. Install & start the frontend

```bash
# Open a new terminal tab
cd frontend
npm install
npm run dev
```

Frontend dev server: [http://localhost:5173](http://localhost:5173)

---

## Project Structure

```
interview-prep-platform/
├── docker-compose.yml          # Local dev databases
├── .env.example                # Environment variable template
├── .gitignore
├── README.md
│
├── backend/
│   ├── src/
│   │   ├── config/             # Env loader
│   │   ├── db/                 # Postgres + Neo4j connections
│   │   ├── llm/                # LLM client wrappers (Groq + generic interface)
│   │   ├── middleware/         # Error handling, validation
│   │   ├── models/             # DB models / query helpers
│   │   ├── routes/             # Express routers (one per resource)
│   │   ├── controllers/        # Route handlers
│   │   ├── services/           # Business logic
│   │   ├── app.js              # Express app setup
│   │   └── server.js           # Entry point
│   ├── package.json
│   └── nodemon.json
│
└── frontend/
    ├── src/
    │   ├── api/                # Axios instance + resource API functions
    │   ├── components/         # Shared UI components
    │   ├── context/            # React context (session state)
    │   ├── pages/              # Page components (7 pages)
    │   ├── utils/              # Utility helpers
    │   ├── App.jsx             # React Router setup
    │   └── main.jsx            # App entry point
    ├── tailwind.config.js
    ├── postcss.config.js
    └── vite.config.js
```

---

## Environment Variables

See [`.env.example`](.env.example) for the full list. Key variables:

| Variable | Description |
|----------|-------------|
| `PORT` | Backend server port (default: `3000`) |
| `POSTGRES_*` | PostgreSQL connection details |
| `NEO4J_URI` | Neo4j Bolt URI |
| `NEO4J_USER` / `NEO4J_PASSWORD` | Neo4j credentials |
| `GROQ_API_KEY` | Groq API key for LLM features |
| `VITE_API_BASE_URL` | Frontend API base URL |

---

## Useful Commands

```bash
# Stop databases
docker compose down

# Stop and remove volumes (fresh start)
docker compose down -v

# View database logs
docker compose logs postgres
docker compose logs neo4j

# Backend lint
cd backend && npm run lint

# Frontend lint
cd frontend && npm run lint
```

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 18, Vite, React Router v6, Tailwind CSS v3, Axios |
| Backend | Node.js 20, Express 4 |
| Relational DB | PostgreSQL 16 (via `pg`) |
| Graph DB | Neo4j 5 (via `neo4j-driver`) |
| LLM | Groq (`groq-sdk`) |
| Dev DB | Docker Compose |
