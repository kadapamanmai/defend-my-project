import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnvFile } from "./lib/env.js";
import { evaluateDefense } from "./lib/evaluator.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, "public");
const MAX_BODY_BYTES = 64 * 1024;
const MAX_FIELD_CHARS = 8000;

loadEnvFile(path.join(__dirname, ".env"));

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

export function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function parseJsonText(raw) {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    const err = new Error("Invalid JSON body.");
    err.statusCode = 400;
    throw err;
  }
}

export function readJsonBody(req) {
  if (req.body !== undefined) {
    if (typeof req.body === "string") {
      return Promise.resolve().then(() => parseJsonText(req.body));
    }
    if (Buffer.isBuffer(req.body)) {
      return Promise.resolve().then(() => parseJsonText(req.body.toString("utf8")));
    }
    return Promise.resolve(req.body && typeof req.body === "object" ? req.body : {});
  }

  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];

    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        const err = new Error("Request body too large.");
        err.statusCode = 413;
        req.destroy(err);
        reject(err);
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      try {
        resolve(parseJsonText(Buffer.concat(chunks).toString("utf8")));
      } catch (err) {
        reject(err);
      }
    });

    req.on("error", reject);
  });
}

function serveStaticFile(reqPath, res) {
  const normalized = reqPath === "/" ? "/index.html" : reqPath;
  const resolved = path.resolve(PUBLIC_DIR, `.${normalized}`);

  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== PUBLIC_DIR) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  fs.readFile(resolved, (err, content) => {
    if (err) {
      res.writeHead(err.code === "ENOENT" ? 404 : 500, {
        "Content-Type": "text/plain; charset=utf-8",
      });
      res.end(err.code === "ENOENT" ? "Not Found" : "Internal Server Error");
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
      "Content-Length": content.length,
    });
    res.end(content);
  });
}

export function validateEvaluateInput(body) {
  const projectDescription = String(body?.projectDescription || "").trim();
  const explanation = String(body?.explanation || "").trim();

  if (!projectDescription) {
    return { error: "Please paste a short project description first." };
  }
  if (!explanation) {
    return { error: "Please explain your project before submitting." };
  }
  if (projectDescription.length > MAX_FIELD_CHARS || explanation.length > MAX_FIELD_CHARS) {
    return { error: `Keep each text box under ${MAX_FIELD_CHARS} characters.` };
  }

  let previousRound = null;
  if (body?.previousRound) {
    const prev = body.previousRound;
    if (!Array.isArray(prev.points) || prev.points.length < 3 || prev.points.length > 5) {
      return { error: "Invalid previousRound points payload." };
    }
    previousRound = {
      score: Math.max(0, Math.min(100, Math.round(Number(prev.score) || 0))),
      explanation: String(prev.explanation || "").slice(0, MAX_FIELD_CHARS),
      followUpQuestion: String(prev.followUpQuestion || "").slice(0, 2000),
      points: prev.points.map((pt, idx) => ({
        id: String(pt?.id || `p${idx + 1}`),
        label: String(pt?.label || `Key Point ${idx + 1}`),
        status: String(pt?.status || "vague"),
        feedback: String(pt?.feedback || ""),
      })),
      claims: Array.isArray(prev.claims)
        ? prev.claims.slice(0, 6).map((cl, idx) => ({
            id: String(cl?.id || `c${idx + 1}`),
            claim: String(cl?.claim || ""),
            status: String(cl?.status || "unproven"),
            reason: String(cl?.reason || ""),
          }))
        : [],
    };
  }

  return { projectDescription, explanation, previousRound };
}

/**
 * Handles GET /api/health for both local HTTP server and Vercel serverless.
 */
export function handleHealth(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method Not Allowed");
    return;
  }

  sendJson(res, 200, {
    ok: true,
    configured: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()),
  });
}

/**
 * Handles POST /api/evaluate for both local HTTP server and Vercel serverless.
 */
export async function handleEvaluate(req, res, evaluator = evaluateDefense) {
  if (req.method !== "POST") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method Not Allowed");
    return;
  }

  try {
    const body = await readJsonBody(req);
    const validated = validateEvaluateInput(body);
    if (validated.error) {
      sendJson(res, 400, { error: validated.error });
      return;
    }

    const result = await evaluator(validated);
    sendJson(res, 200, result);
  } catch (err) {
    const statusCode = err?.statusCode || 500;
    const message = err?.message || "Evaluation failed.";
    sendJson(res, statusCode, { error: message });
  }
}

/**
 * Creates the HTTP server for Defend My Project.
 */
export function createAppServer({ evaluator = evaluateDefense } = {}) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    if (req.method === "GET" && url.pathname === "/api/health") {
      handleHealth(req, res);
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/evaluate") {
      await handleEvaluate(req, res, evaluator);
      return;
    }

    if (req.method === "GET" || req.method === "HEAD") {
      serveStaticFile(url.pathname, res);
      return;
    }

    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method Not Allowed");
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const port = Number(process.env.PORT) || 3000;
  const server = createAppServer();
  server.listen(port, () => {
    const hasKey = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim());
    console.log(`Defend My Project running at http://localhost:${port}`);
    if (!hasKey) {
      console.log("Warning: GEMINI_API_KEY is empty. Add it to .env and restart.");
    }
  });
}

export default createAppServer();
