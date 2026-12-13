import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadEnvFile } from "../lib/env.js";
import { evaluateDefense, normalizeEvaluationResult } from "../lib/evaluator.js";
import { createAppServer, handleEvaluate, readJsonBody } from "../server.js";
import healthHandler from "../api/health.js";
import evaluateHandler from "../api/evaluate.js";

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

test("normalizeEvaluationResult locks points and claims, keeps verbatim Caught You quote, and populates nextPractice on retry", () => {
  const previousRound = {
    score: 42,
    explanation: "First try",
    followUpQuestion: "How do you prevent slot overbooking?",
    points: [
      { id: "p1", label: "Problem & Value", status: "covered", feedback: "Clear." },
      { id: "p2", label: "Capacity Locking", status: "missed", feedback: "Not mentioned." },
      { id: "p3", label: "Failure Modes", status: "vague", feedback: "Hand-wavy." },
    ],
    claims: [
      {
        id: "c1",
        claim: "Prevents kitchen overload during lunch rush",
        status: "unproven",
        reason: "No capacity cap mechanism described.",
      },
      {
        id: "c2",
        claim: "Lets students skip 20-minute lines",
        status: "shaky",
        reason: "Pickup flow is vague.",
      },
    ],
  };

  const retryExplanation =
    "We cap each 10-minute slot in Postgres using atomic row locks, and our retry handler keeps everything fast automatically.";

  const modelOutput = {
    score: 81,
    verdict: "Much sharper on locking, still light on fallback behavior.",
    improvementSummary: "You fixed capacity locking with atomic DB checks.",
    nextPractice: "Practise explaining what happens when a kitchen falls behind on locked slots.",
    caughtYouQuote: "keeps everything fast automatically",
    followUpQuestion: "What actually prevents queue buildup if prep takes longer than 10 minutes?",
    claims: [
      {
        id: "c1",
        claim: "Should stay locked to previous claim text",
        status: "defended",
        reason: "Explained per-slot capacity cap with atomic Postgres locks.",
      },
      {
        id: "c2",
        claim: "Ignored",
        status: "shaky",
        reason: "Still assumes kitchen throughput matches pickup slots.",
      },
    ],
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

  const normalized = normalizeEvaluationResult(modelOutput, previousRound, retryExplanation);
  assert.equal(normalized.score, 81);
  assert.equal(normalized.previousScore, 42);
  assert.equal(
    normalized.nextPractice,
    "Practise explaining what happens when a kitchen falls behind on locked slots."
  );
  assert.equal(normalized.caughtYouQuote, "keeps everything fast automatically");
  assert.match(normalized.followUpQuestion, /"keeps everything fast automatically"/);
  assert.deepEqual(
    normalized.points.map((p) => p.label),
    ["Problem & Value", "Capacity Locking", "Failure Modes"]
  );
  assert.deepEqual(
    normalized.claims.map((c) => c.claim),
    [
      "Prevents kitchen overload during lunch rush",
      "Lets students skip 20-minute lines",
    ]
  );
  assert.equal(normalized.claims[0].previousStatus, "unproven");
  assert.equal(normalized.claims[0].status, "defended");
  assert.equal(normalized.claims[0].improved, true);
  assert.equal(normalized.points[0].hint, "");
  assert.equal(normalized.points[1].improved, true);
});

test("evaluateDefense sends key in header to gemini-3.8-flash and parses claims + Caught You quote", async () => {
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
                    nextPractice: "",
                    caughtYouQuote: "Students pick food and a pickup slot",
                    followUpQuestion:
                      'You wrote "Students pick food and a pickup slot" — what stops 50 students from picking the exact same slot?',
                    claims: [
                      {
                        id: "c1",
                        claim: "Campus meal pre-order app",
                        status: "defended",
                        reason: "Core flow matches pre-ordering.",
                      },
                      {
                        id: "c2",
                        claim: "Prevents kitchen overload",
                        status: "unproven",
                        reason: "No capacity limit was explained.",
                      },
                    ],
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
    projectDescription: "Campus meal pre-order app that prevents kitchen overload",
    explanation: "Students pick food and a pickup slot.",
    apiKey: "secret-test-key",
    fetchImpl: mockFetch,
  });

  assert.equal(capturedUrl.includes("models/gemini-3.8-flash:generateContent"), true);
  assert.equal(capturedUrl.includes("secret-test-key"), false);
  assert.equal(capturedHeaders["x-goog-api-key"], "secret-test-key");
  assert.equal(result.score, 55);
  assert.equal(result.nextPractice, "");
  assert.equal(result.caughtYouQuote, "Students pick food and a pickup slot");
  assert.equal(result.claims.length, 2);
  assert.equal(result.claims[1].status, "unproven");
  assert.equal(result.points.length, 3);
});

test("HTTP server protects .env, serves all three UI features, and evaluates round + retry", async () => {
  const server = createAppServer({
    evaluator: async ({ previousRound }) => ({
      score: previousRound ? 84 : 48,
      previousScore: previousRound ? previousRound.score : null,
      verdict: previousRound ? "Strong improvement." : "Too vague on architecture.",
      improvementSummary: previousRound ? "Addressed concurrency." : "",
      nextPractice: previousRound ? "Practise explaining kitchen delay fallbacks." : "",
      caughtYouQuote: previousRound ? "lock slots with transactions" : "Students book slots",
      followUpQuestion: previousRound
        ? 'You said "lock slots with transactions" — what happens if a transaction deadlocks at peak lunch?'
        : 'You said "Students book slots" — how do you cap slot capacity?',
      claims: [
        {
          id: "c1",
          claim: "Prevents overbooking",
          status: previousRound ? "defended" : "unproven",
          previousStatus: previousRound ? "unproven" : null,
          improved: Boolean(previousRound),
          reason: previousRound ? "Backed by DB transactions." : "Not explained.",
        },
      ],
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
    assert.match(html, /Claim Check/);
    assert.match(html, /Caught You/);
    assert.match(html, /Defence Card/);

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
        projectDescription: "Meal pre-order app that prevents overbooking",
        explanation: "Students book slots.",
      }),
    });
    assert.equal(round1Res.status, 200);
    const round1 = await round1Res.json();
    assert.equal(round1.score, 48);
    assert.equal(round1.claims[0].status, "unproven");

    const round2Res = await fetch(`${baseUrl}/api/evaluate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        projectDescription: "Meal pre-order app that prevents overbooking",
        explanation: "We lock slots with transactions.",
        previousRound: {
          score: round1.score,
          explanation: "Students book slots.",
          followUpQuestion: round1.followUpQuestion,
          points: round1.points,
          claims: round1.claims,
        },
      }),
    });
    assert.equal(round2Res.status, 200);
    const round2 = await round2Res.json();
    assert.equal(round2.previousScore, 48);
    assert.equal(round2.score, 84);
    assert.equal(round2.claims[0].status, "defended");
    assert.equal(round2.nextPractice, "Practise explaining kitchen delay fallbacks.");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

function createMockRes() {
  return {
    statusCode: 200,
    headers: {},
    body: "",
    writeHead(code, headers = {}) {
      this.statusCode = code;
      this.headers = headers;
    },
    end(chunk = "") {
      this.body += String(chunk);
    },
  };
}

test("Vercel api/health and api/evaluate handlers support pre-parsed req.body and method guards", async () => {
  const healthGetRes = createMockRes();
  healthHandler({ method: "GET" }, healthGetRes);
  assert.equal(healthGetRes.statusCode, 200);
  const healthPayload = JSON.parse(healthGetRes.body);
  assert.equal(healthPayload.ok, true);
  assert.equal(typeof healthPayload.configured, "boolean");

  const healthPostRes = createMockRes();
  healthHandler({ method: "POST" }, healthPostRes);
  assert.equal(healthPostRes.statusCode, 405);

  const evalGetRes = createMockRes();
  await evaluateHandler({ method: "GET" }, evalGetRes);
  assert.equal(evalGetRes.statusCode, 405);

  const evalBadRes = createMockRes();
  await evaluateHandler(
    { method: "POST", body: { projectDescription: "", explanation: "" } },
    evalBadRes
  );
  assert.equal(evalBadRes.statusCode, 400);

  const parsedObj = await readJsonBody({ body: { hello: "world" } });
  assert.deepEqual(parsedObj, { hello: "world" });

  const parsedStr = await readJsonBody({ body: '{"hello":"str"}' });
  assert.deepEqual(parsedStr, { hello: "str" });

  const parsedBuf = await readJsonBody({ body: Buffer.from('{"hello":"buf"}') });
  assert.deepEqual(parsedBuf, { hello: "buf" });

  await assert.rejects(() => readJsonBody({ body: "{bad-json" }), {
    statusCode: 400,
  });

  const evalOkRes = createMockRes();
  await handleEvaluate(
    {
      method: "POST",
      body: {
        projectDescription: "Short project description",
        explanation: "Concrete explanation",
      },
    },
    evalOkRes,
    async () => ({ score: 77, verdict: "Solid.", points: [], claims: [] })
  );
  assert.equal(evalOkRes.statusCode, 200);
  assert.equal(JSON.parse(evalOkRes.body).score, 77);
});
