import { handleHealth } from "../server.js";

/**
 * Vercel serverless health-check endpoint (GET /api/health).
 */
export default function handler(req, res) {
  return handleHealth(req, res);
}
