import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadEnvFile } from "../lib/env.js";
import { evaluateDefense, normalizeEvaluationResult } from "../lib/evaluator.js";
import { createAppServer } from "../server.js";

test("loadEnvFile reads values without overwriting existing env vars", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "defend-env-"));
  const envPath = path.join(tmpDir, ".env");
  fs.writeFileSync(
    envPath,
    '# comment\nTEST_KEY_ONE="abc123"\nTEST_KEY_TWO=xyz\n',
    "utf8"
  );

  delete process.env.TEST_KEY_ONE;
  process.env.TEST_KEY_TWO = "already_set";

  try {
    loadEnvFile(envPath);
    assert.equal(process.env.TEST_KEY_ONE, "abc123");
    assert.equal(process.env.TEST_KEY_TWO, "already_set");
  } finally {
    delete process.env.TEST_KEY_ONE;
    delete process.env.TEST_KEY_TWO;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("normalizeEvaluationResult locks same key points and computes improvements on retry", () => {
  const previousRound = {
    score: 42,
    explanation: "First try",
    followUpQuestion: "How do you prevent slot overbooking?",
    points: [
      { id: "p1", label: "Problem & Value", status: "covered", feedback: "Clear." },
      { id: "p2", label: "Capacity Locking", status: "missed", feedback: "Not mentioned." },
      { id: "p3", label: "Failure Modes", status: "vague", feedback: "Hand-wavy." },
    ],
  };

  const modelOutput = {
    score: 81,
    verdict: "Much sharper on locking, still light on fallback behavior.",
    improvementSummary: "You fixed capacity locking with atomic DB checks.",
    followUpQuestion: "What happens if the payment webhook arrives 2 minutes late?",
    points: [
      {
        id: "p1",
        label: "Renamed Label Should Be Ignored",
        status: "covered",
        feedback: "Still solid.",
        hint: "Should be stripped when covered",
        improvement: "Maintained clarity.",
      },
      {
        id: "p2",
        label: "Ignored",
        status: "covered",
        feedback: "Explained atomic slot reservation.",
        hint: "Should be cleared",
        improvement: "Added row-level lock details.",
      },
      {
        id: "p3",
        label: "Ignored",
        status: "vague",
        feedback: "Mentioned retries, not idempotency.",
        hint: "Think about duplicate webhook deliveries.",
        improvement: "Partial progress on retries.",
      },
    ],
  };

  const normalized = normalizeEvaluationResult(modelOutput, previousRound);
  assert.equal(normalized.score, 81);
  assert.equal(normalized.previousScore, 42);
  assert.deepEqual(
    normalized.points.map((p) => p.label),
    ["Problem & Value", "Capacity Locking", "Failure Modes"]
  );
  assert.equal(normalized.points[0].hint, "");
  assert.equal(normalized.points[0].improved, false);
  assert.equal(normalized.points[1].previousStatus, "missed");
  assert.equal(normalized.points[1].status, "covered");
  assert.equal(normalized.points[1].improved, true);
  assert.equal(normalized.points[2].hint, "Think about duplicate webhook deliveries.");
});

test("evaluateDefense sends key in header and parses Gemini response", async () => {
  let capturedUrl = "";
  let capturedHeaders = null;

  const mockFetch = async (url, init) => {
    capturedUrl = url;
    capturedHeaders = init.headers;
    return {
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    score: 55,
                    verdict: "Decent start, missing failure handling.",
                    improvementSummary: "",
                    followUpQuestion: "What happens when two users book the last slot simultaneously?",
                    points: [
                      {
                        id: "p1",
                        label: "User Problem",
                        status: "covered",
                        feedback: "Clear user pain point.",
                        hint: "",
                        improvement: "",
                      },
                      {
                        id: "p2",
                        label: "Core Architecture",
                        status: "vague",
                        feedback: "High level only.",
                        hint: "Explain how slots map to kitchen capacity.",
                        improvement: "",
                      },
                      {
                        id: "p3",
                        label: "Concurrency & Edge Cases",
                        status: "missed",
                        feedback: "Not addressed.",
                        hint: "Consider race conditions on the final slot.",
                        improvement: "",
                      },
                    ],
                  }),
                },
              ],
            },
          },
        ],
      }),
    };
  };

  const result = await evaluateDefense({
    projectDescription: "Campus meal pre-order app",
    explanation: "Students pick food and a pickup slot.",
    apiKey: "secret-test-key",
    fetchImpl: mockFetch,
  });

  assert.equal(capturedUrl.includes("models/gemini-3.8-flash:generateContent"), true);
  assert.equal(capturedUrl.includes("secret-test-key"), false);
  assert.equal(capturedHeaders["x-goog-api-key"], "secret-test-key");
  assert.equal(result.score, 55);
  assert.equal(result.points.length, 3);
});

test("HTTP server protects .env, validates input, and evaluates round + retry", async () => {
  const server = createAppServer({
    evaluator: async ({ previousRound }) => ({
      score: previousRound ? 84 : 48,
      previousScore: previousRound ? previousRound.score : null,
      verdict: previousRound ? "Strong improvement." : "Too vague on architecture.",
      improvementSummary: previousRound ? "Addressed concurrency." : "",
      followUpQuestion: "How do you handle kitchen delays?",
      points: [
        {
          id: "p1",
          label: "Problem",
          status: "covered",
          previousStatus: previousRound ? "covered" : null,
          improved: false,
          feedback: "Clear.",
          hint: "",
          improvement: previousRound ? "Kept strong." : "",
        },
        {
          id: "p2",
          label: "Architecture",
          status: previousRound ? "covered" : "vague",
          previousStatus: previousRound ? "vague" : null,
          improved: Boolean(previousRound),
          feedback: previousRound ? "Concrete flow." : "Needs specifics.",
          hint: previousRound ? "" : "Explain state transitions.",
          improvement: previousRound ? "Added state flow." : "",
        },
        {
          id: "p3",
          label: "Edge Cases",
          status: previousRound ? "vague" : "missed",
          previousStatus: previousRound ? "missed" : null,
          improved: Boolean(previousRound),
          feedback: "Check bursts.",
          hint: "Consider burst traffic.",
          improvement: previousRound ? "Mentioned locks." : "",
        },
      ],
    }),
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const homeRes = await fetch(`${baseUrl}/`);
    assert.equal(homeRes.status, 200);
    const html = await homeRes.text();
    assert.match(html, /Defend My Project/);

    const envRes = await fetch(`${baseUrl}/.env`);
    assert.equal(envRes.status, 404);

    const traversalRes = await fetch(`${baseUrl}/../.env`);
    assert.ok(traversalRes.status === 403 || traversalRes.status === 404);

    const badRes = await fetch(`${baseUrl}/api/evaluate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ projectDescription: "", explanation: "" }),
    });
    assert.equal(badRes.status, 400);

    const round1Res = await fetch(`${baseUrl}/api/evaluate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectDescription: "Meal pre-order app",
        explanation: "Students book slots.",
      }),
    });
    assert.equal(round1Res.status, 200);
    const round1 = await round1Res.json();
    assert.equal(round1.score, 48);

    const round2Res = await fetch(`${baseUrl}/api/evaluate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectDescription: "Meal pre-order app",
        explanation: "We lock slots with transactions.",
        previousRound: {
          score: round1.score,
          explanation: "Students book slots.",
          followUpQuestion: round1.followUpQuestion,
          points: round1.points,
        },
      }),
    });
    assert.equal(round2Res.status, 200);
    const round2 = await round2Res.json();
    assert.equal(round2.previousScore, 48);
    assert.equal(round2.score, 84);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
