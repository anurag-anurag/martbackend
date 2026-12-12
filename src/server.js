import http from "node:http";
import mongoose from "mongoose";
import { attachLive } from "./live.js";
import { createApp } from "./app.js";
import { getConfig } from "./config.js";
import { connect } from "./db.js";
import { startGenerationWorker } from "./jobs/generation.js";
import { startAlertJob } from "./jobs/alerts.js";
import { startWhatsappWorker } from "./jobs/whatsapp.js";

import { startTelemetryFlush } from "./developer/telemetry.js";

const config = getConfig();
const hostedDevelopment = config.NODE_ENV === "development" && config.MONGODB_URI.startsWith("mongodb+srv:");
try {
  await connect(config, { initialize: !hostedDevelopment });
} catch (error) {
  await mongoose.disconnect().catch(() => {});
  if (error.code === "ENOTFOUND")
    throw new Error(
      "MongoDB DNS lookup failed. Verify the hostname from the Atlas driver URI.",
    );
  if (error.code === 18 || error.code === 8000)
    throw new Error(
      "MongoDB authentication failed. Verify the Atlas user and password encoding.",
    );
  if (error.code === 13)
    throw new Error(
      "MongoDB access was denied. Verify database permissions for the Render user.",
    );
  if (error.code === 85 || error.code === 86)
    throw new Error(
      `MongoDB index definition conflicts with an existing index (code ${error.code}). Check the model reported above.`,
    );
  if (error.name === "MongooseServerSelectionError")
    throw new Error(
      "MongoDB is unreachable. Verify cluster status, TLS and the Render outbound IP allowlist.",
    );
  const code = Number.isSafeInteger(error.code) ? ` (code ${error.code})` : "";
  throw new Error(
    `MongoDB startup failed${code}. Verify that the database supports transactions and that the app can initialize collections and indexes.`,
  );
}
const app = createApp(config);
const server = http.createServer(app);
const io = attachLive(app, server, config);
// Hosted data can already have workers running on the deployed server.
const stopTelemetry = hostedDevelopment ? null : startTelemetryFlush(config);
const stopJobs = hostedDevelopment ? [] : [
  startGenerationWorker(app.get("generation"), app.get("uploads"), io, app.get("media")),
  startAlertJob(io, config.STORE_TIMEZONE),
  startWhatsappWorker(config, io),
];
server.listen(config.PORT, config.HOST, () => {
  const host = config.HOST.includes(":") && !config.HOST.startsWith("[") ? `[${config.HOST}]` : config.HOST;
  console.log("MongoDB connected");
  console.log(`Surya General Store backend: http://${host}:${config.PORT}`);
});
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, () => {
    stopJobs.forEach(stop => stop());
    io.close(async () => {
      await stopTelemetry?.();
      await mongoose.disconnect();
      process.exit(0);
    });
  });
