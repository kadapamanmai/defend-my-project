import { handleEvaluate } from "../server.js";

/**
 * Vercel serverless evaluation endpoint (POST /api/evaluate).
 */
export default async function handler(req, res) {
  return handleEvaluate(req, res);
}
