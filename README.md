# SmartMart 360 Backend

Express and MongoDB API for SmartMart 360 catalogue, POS, inventory, sales, invoicing, and accounting.

## Run locally

1. Install Node.js 22 and run `npm ci`.
2. Copy `.env.example` to `.env`. Generate a value for `JWT_SECRET` with
   `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`.
3. Set `MONGODB_URI` to a database on a MongoDB replica set or MongoDB Atlas.
   For a local replica set, run `npm run dev:db` in a separate terminal and use
   the default URI in the template.
4. Run `npm run dev` for watch mode or `npm start` for a regular start.

The default API is at http://127.0.0.1:4000/api/v1. Use `/api/v1/health` for
liveness and `/api/v1/ready` for MongoDB readiness. Run `npm run setup:admin`
to create the first owner for a new database.

## Test

Run `npm test` for domain tests. Run `npm run test:integration` with a local
MongoDB replica set. The integration suite creates and removes its own
randomly named test database. You can point it to a separate local instance
with `MONGO_TEST_URI`.

## Deploy

Install with `npm ci --omit=dev` and start with `npm start`. Supply credentials
through the hosting environment. Set `NODE_ENV=production`, `HOST=0.0.0.0`,
`COOKIE_SECURE=true`, HTTPS origins in `APP_ORIGINS`, and the appropriate
`TRUST_PROXY` setting. Use `MEDIA_STORAGE=gridfs` for hosted deployments
with an ephemeral filesystem. Keep the frontend and its API proxy on the
same site for cookie-based sign-in.
