import dotenv from "dotenv";
import { isIP } from "node:net";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import { z } from "zod";

dotenv.config({
  path: fileURLToPath(new URL("../../.env", import.meta.url)),
  quiet: true,
});
const schema = z.object({
  NODE_ENV: z
    .enum(["development", "test", "production"])
    .default("development"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  MONGODB_URI: z.string().regex(/^mongodb(\+srv)?:\/\//),
  MONGODB_DNS_SERVERS: z
    .string()
    .default("")
    .transform((value) =>
      value
        .split(",")
        .map((server) => server.trim())
        .filter(Boolean),
    )
    .refine(
      (servers) => servers.every((server) => isIP(server) !== 0),
      "Use comma-separated DNS server IP addresses.",
    ),
  JWT_SECRET: z.string().min(32),
  APP_ORIGINS: z
    .string()
    .default("http://localhost:5173,http://127.0.0.1:5173"),
  NATIVE_APP_ORIGINS: z
    .string()
    .default("https://localhost,capacitor://localhost,http://localhost"),
  COOKIE_SECURE: z.enum(["true", "false"]).default("false"),
  TRUST_PROXY: z.coerce.number().int().min(0).max(2).default(0),
  REQUEST_LOG: z.enum(["true", "false"]).default("false"),
  UPLOAD_DIR: z.string().min(1).optional(),
  MEDIA_STORAGE: z.enum(["disk", "gridfs"]).default("disk"),
  IMAGE_TO_3D_EXECUTABLE: z.string().min(1).optional(),
  IMAGE_TO_3D_ARGS: z.string().default("[]"),
  IMAGE_TO_3D_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(5000)
    .max(7200000)
    .default(900000),
  AI_PROVIDER: z
    .enum(["store", "cloudflare", "ollama", "gemini", "groq", "openai"])
    .default("store"),
  AI_FREE_ONLY: z.enum(["true", "false"]).default("true"),
  AI_CLOUDFLARE_ACCOUNT_ID: z
    .string()
    .regex(/^[a-f\d]{32}$/i)
    .or(z.literal(""))
    .default(""),
  AI_API_KEY: z.string().max(2048).default(""),
  AI_MODEL: z.string().max(120).default(""),
  PRODUCT_AI_ENABLED: z.enum(["true","false"]).default("true"),
  PRODUCT_AI_FREE_ONLY: z.literal("true").default("true"),
  PRODUCT_AI_ALLOW_PAID_FALLBACK: z.literal("false").default("false"),
  PRODUCT_SERPAPI_MONTHLY_LIMIT: z.coerce.number().int().min(0).max(250).default(250),
  PRODUCT_SERPAPI_SAFETY_LIMIT: z.coerce.number().int().min(0).max(250).default(225),
  PRODUCT_GEMINI_MODEL: z.enum(["gemini-3.5-flash-lite","gemini-3.1-flash-lite"]).default("gemini-3.5-flash-lite"),
  PRODUCT_GEMINI_UNBILLED: z.enum(["true","false"]).default("false"),
  PRODUCT_GEMINI_RPD: z.coerce.number().int().min(1).max(100).default(20),
  PRODUCT_GEMINI_RPM: z.coerce.number().int().min(1).max(10).default(3),
  PRODUCT_AI_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(2000).max(45000).default(30000),
  PRODUCT_AI_CACHE_ENABLED: z.enum(["true","false"]).default("true"),
  PRODUCT_AI_CACHE_TTL_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  PRODUCT_SERPAPI_KEY: z.string().trim().max(256).default(""),
  PRODUCT_GEMINI_API_KEY: z.string().trim().max(256).default(""),
  AI_DAILY_NEURON_LIMIT: z.coerce.number().int().min(0).max(10000).default(9000),
  SERVER_MONITOR_URL: z.string().trim().max(200).default(""),
  SERVER_MONITOR_BRIDGE_SECRET: z.string().trim().max(256).default(""),
  DEVELOPER_ENABLED: z.enum(["true", "false"]).default("false"),
  DEVELOPER_TELEMETRY: z.enum(["true", "false"]).default("false"),
  DEVELOPER_RETENTION_DAYS: z.coerce.number().int().min(7).max(90).default(30),
  DEVELOPER_ENCRYPTION_KEY: z.string().regex(/^[a-f0-9]{64}$/i).or(z.literal("")).default(""),
  YOUTUBE_API_KEY: z.string().trim().max(128).default(""),
  YOUTUBE_SEARCH_DAILY_QUOTA: z.coerce.number().int().min(0).max(100000).default(100),
  YOUTUBE_DATA_DAILY_QUOTA: z.coerce.number().int().min(0).max(1000000).default(10000),
  YOUTUBE_REGION: z.string().trim().regex(/^[A-Z]{2}$/).default("IN"),
  STORE_TIMEZONE: z.string().default("Asia/Kolkata"),
  WHATSAPP_PHONE_NUMBER_ID: z.string().regex(/^\d+$/).optional(),
  WHATSAPP_GRAPH_VERSION: z
    .string()
    .regex(/^v\d+\.\d+$/)
    .optional(),
  WHATSAPP_ACCESS_TOKEN: z.string().min(1).optional(),
  WHATSAPP_APP_SECRET: z.string().min(1).optional(),
  WHATSAPP_VERIFY_TOKEN: z.string().min(16).optional(),
  WHATSAPP_TEST_RECIPIENT: z.string().min(1).optional(),
});

function requireHostedDatabase(uri) {
  let address;
  try {
    // Use the same parser as the connection to catch unescaped credentials and invalid SRV options.
    new mongoose.mongo.MongoClient(uri);
    address = new URL(uri);
    const authority = uri.slice(uri.indexOf("://") + 3).split(/[/?#]/, 1)[0];
    const [credentials, host, ...extra] = authority.split("@");
    const parts = credentials.split(":");
    if (
      !host ||
      extra.length ||
      parts.length !== 2 ||
      parts.some((part) => !part || /[$[\]\s]/.test(part))
    ) {
      throw new Error("Invalid user information.");
    }
  } catch {
    throw new Error(
      "Render MONGODB_URI is invalid. Copy the Atlas driver URI and percent-encode reserved password characters.",
    );
  }
  const options = new Map(
    [...address.searchParams].map(([key, value]) => [
      key.toLowerCase(),
      value.toLowerCase(),
    ]),
  );
  const insecure =
    ["tls", "ssl"].some((key) => options.get(key) === "false") ||
    [
      "tlsinsecure",
      "tlsallowinvalidcertificates",
      "tlsallowinvalidhostnames",
    ].some((key) => options.get(key) === "true");
  if (
    address.protocol !== "mongodb+srv:" ||
    !address.hostname.toLowerCase().endsWith(".mongodb.net") ||
    !/^\/[a-z0-9_-]+$/i.test(address.pathname) ||
    insecure
  ) {
    throw new Error(
      "Render MONGODB_URI must use an Atlas SRV hostname, a named database and verified TLS.",
    );
  }
}

export function getConfig(environment = process.env) {
  const values = schema.parse(environment);
  const origins = [
    ...new Set(
      values.APP_ORIGINS.split(",").map((value) => {
        let url;
        try {
          url = new URL(value.trim());
        } catch {
          throw new Error("APP_ORIGINS must contain valid web origins.");
        }
        if (
          !["http:", "https:"].includes(url.protocol) ||
          url.username ||
          url.password ||
          url.pathname !== "/" ||
          url.search ||
          url.hash
        ) {
          throw new Error(
            "APP_ORIGINS must list web origins without credentials or paths.",
          );
        }
        return url.origin;
      }),
    ),
  ];
  const nativeOrigins = [
    ...new Set(
      values.NATIVE_APP_ORIGINS.split(",")
        .map((value) => value.trim())
        .filter(Boolean)
        .map((value) => {
          let url;
          try {
            url = new URL(value);
          } catch {
            throw new Error("NATIVE_APP_ORIGINS must contain valid WebView origins.");
          }
          if (
            !["http:", "https:", "capacitor:"].includes(url.protocol) ||
            url.username ||
            url.password ||
            (url.pathname && url.pathname !== "/") ||
            url.search ||
            url.hash ||
            !["localhost", "127.0.0.1"].includes(url.hostname)
          ) {
            throw new Error("NATIVE_APP_ORIGINS may only whitelist local Capacitor WebView origins.");
          }
          return url.origin;
        }),
    ),
  ];
  const production = values.NODE_ENV === "production";
  if (
    production &&
    (values.COOKIE_SECURE !== "true" ||
      origins.some((origin) => !origin.startsWith("https://")))
  ) {
    throw new Error(
      "Production requires COOKIE_SECURE=true and HTTPS APP_ORIGINS.",
    );
  }
  if (production && environment.RENDER === "true") {
    if (values.MEDIA_STORAGE === "disk" && !values.UPLOAD_DIR) {
      throw new Error(
        "Hosted media requires MEDIA_STORAGE=gridfs or a persistent UPLOAD_DIR.",
      );
    }
    requireHostedDatabase(values.MONGODB_URI);
  }
  new Intl.DateTimeFormat("en", { timeZone: values.STORE_TIMEZONE });
  return {
    ...values,
    origins,
    nativeOrigins,
    production,
    secure: values.COOKIE_SECURE === "true",
  };
}
