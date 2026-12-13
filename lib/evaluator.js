const DEFAULT_MODEL = "gemini-2.5-flash";
const VALID_STATUSES = new Set(["covered", "vague", "missed"]);
const STATUS_RANK = { missed: 0, vague: 1, covered: 2 };

const SYSTEM_INSTRUCTION = `You are a tough but fair technical and product interviewer running "Defend My Project".

Your job:
1. Evaluate how well the candidate explains and defends their project based on their short project description.
2. Be direct, demanding, and constructive—no fluff, no false praise.
3. Give HINTS only, NEVER model answers. A hint points out what angle, concrete detail, edge case, or trade-off the candidate must explain next. Never write sample paragraphs, scripts, or ready-to-copy answers.
4. Ask exactly ONE hard, specific follow-up question that targets the biggest gap, riskiest assumption, or hand-waved claim.
5. Score fairly from 0 to 100 based on the gap map:
   - "covered" points earn full credit when specific and defensible.
   - "vague" points earn partial credit (hand-wavy, missing mechanism, or lacking concrete detail).
   - "missed" points earn zero/minimal credit.`;

const EVALUATION_SCHEMA = {
  type: "OBJECT",
  properties: {
    score: {
      type: "INTEGER",
      description: "Overall defense score from 0 to 100.",
    },
    verdict: {
      type: "STRING",
      description: "1-2 concise sentences summarizing the interviewer's assessment.",
    },
    improvementSummary: {
      type: "STRING",
      description:
        "On a retry, 1-2 sentences explaining what improved and what still needs work. Empty string on the first round.",
    },
    followUpQuestion: {
      type: "STRING",
      description: "Exactly one hard, specific follow-up question.",
    },
    points: {
      type: "ARRAY",
      description: "3 to 5 key points for defending this project.",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          label: { type: "STRING" },
          status: {
            type: "STRING",
            enum: ["covered", "vague", "missed"],
          },
          feedback: {
            type: "STRING",
            description: "1-2 concise sentences evaluating this point.",
          },
          hint: {
            type: "STRING",
            description:
              "Actionable hint (not a model answer) if vague or missed; empty string if covered.",
          },
          improvement: {
            type: "STRING",
            description:
              "On a retry, short note on what improved or stayed unresolved vs the previous round; empty string on the first round.",
          },
        },
        required: ["id", "label", "status", "feedback", "hint", "improvement"],
      },
    },
  },
  required: [
    "score",
    "verdict",
    "improvementSummary",
    "followUpQuestion",
    "points",
  ],
};

/**
 * Builds the user prompt for either the initial evaluation or a retry round.
 */
export function buildPrompt({ projectDescription, explanation, previousRound }) {
  if (!previousRound) {
    return `Project Description:
${projectDescription}

Candidate Explanation:
${explanation}

Task (Round 1):
- Identify 3 to 5 essential key points (ids "p1", "p2", ...) required to credibly defend this specific project (e.g., problem & user value, core architecture/mechanism, key trade-offs, failure modes/limits, verification/impact as appropriate).
- Mark each point as "covered", "vague", or "missed".
- For every "vague" or "missed" point, provide a short hint telling the candidate what to think through—never a model answer. Set hint to "" when covered.
- Set improvementSummary and each point's improvement to "".
- Ask one hard follow-up question targeting the biggest gap.`;
  }

  const lockedPoints = previousRound.points
    .map(
      (pt, index) =>
        `${index + 1}. id="${pt.id}" | label="${pt.label}" | previousStatus="${pt.status}" | previousFeedback="${pt.feedback}"`
    )
    .join("\n");

  return `Project Description:
${projectDescription}

Previous Round Score: ${previousRound.score}/100
Previous Hard Follow-Up Question:
${previousRound.followUpQuestion}

Previous Candidate Explanation:
${previousRound.explanation}

Locked Key Points (YOU MUST KEEP THESE EXACT ids AND labels IN THE EXACT SAME ORDER):
${lockedPoints}

Candidate Retry Explanation:
${explanation}

Task (Retry Evaluation):
- Keep the EXACT same ${previousRound.points.length} key points (same id and label, same order). Do NOT add, remove, or rename points.
- The candidate may have written a full rewrite OR focused on answering the follow-up question and filling prior gaps. Evaluate their demonstrated understanding across the retry (combined with previously established points unless contradicted), holding a tough but fair standard.
- Update each point's status ("covered", "vague", or "missed"), feedback, hint (hints only, "" if covered), and improvement (briefly state what improved or what is still missing compared to the previous round).
- Provide an updated score (0-100) that fairly reflects progress vs the previous ${previousRound.score}/100, a concise improvementSummary, and one hard next follow-up question.`;
}

/**
 * Normalizes and enforces structural guarantees on Gemini's evaluation response.
 */
export function normalizeEvaluationResult(raw, previousRound) {
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  const score = Math.max(0, Math.min(100, Math.round(Number(parsed?.score) || 0)));
  const rawPoints = Array.isArray(parsed?.points) ? parsed.points : [];

  let points;
  if (previousRound && Array.isArray(previousRound.points) && previousRound.points.length > 0) {
    const byId = new Map(
      rawPoints.filter((pt) => pt && pt.id).map((pt) => [String(pt.id), pt])
    );

    points = previousRound.points.map((prev, idx) => {
      const match = byId.get(String(prev.id)) || rawPoints[idx] || {};
      const status = VALID_STATUSES.has(match.status) ? match.status : prev.status;
      const prevRank = STATUS_RANK[prev.status] ?? 0;
      const nextRank = STATUS_RANK[status] ?? 0;

      return {
        id: String(prev.id),
        label: String(prev.label),
        status,
        previousStatus: prev.status,
        improved: nextRank > prevRank,
        feedback: String(match.feedback || "").trim() || prev.feedback,
        hint: status === "covered" ? "" : String(match.hint || "").trim(),
        improvement: String(match.improvement || "").trim(),
      };
    });
  } else {
    points = rawPoints.slice(0, 5).map((pt, idx) => {
      const status = VALID_STATUSES.has(pt?.status) ? pt.status : "vague";
      return {
        id: String(pt?.id || `p${idx + 1}`),
        label: String(pt?.label || `Key Point ${idx + 1}`).trim(),
        status,
        previousStatus: null,
        improved: false,
        feedback: String(pt?.feedback || "").trim(),
        hint: status === "covered" ? "" : String(pt?.hint || "").trim(),
        improvement: "",
      };
    });

    if (points.length < 3) {
      throw new Error("Model returned fewer than 3 gap-map points.");
    }
  }

  return {
    score,
    previousScore: previousRound ? previousRound.score : null,
    verdict: String(parsed?.verdict || "").trim(),
    improvementSummary: previousRound
      ? String(parsed?.improvementSummary || "").trim()
      : "",
    followUpQuestion: String(parsed?.followUpQuestion || "").trim(),
    points,
  };
}

/**
 * Calls the Gemini generateContent REST API and returns a normalized evaluation.
 */
export async function evaluateDefense({
  projectDescription,
  explanation,
  previousRound = null,
  apiKey = process.env.GEMINI_API_KEY,
  model = process.env.GEMINI_MODEL || DEFAULT_MODEL,
  fetchImpl = fetch,
}) {
  if (!apiKey || !apiKey.trim()) {
    const err = new Error(
      "GEMINI_API_KEY is missing. Paste your API key into the .env file and restart the server."
    );
    err.statusCode = 500;
    throw err;
  }

  const prompt = buildPrompt({ projectDescription, explanation, previousRound });
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;

  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey.trim(),
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: SYSTEM_INSTRUCTION }],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: prompt }],
        },
      ],
      generationConfig: {
        temperature: 0.4,
        responseMimeType: "application/json",
        responseSchema: EVALUATION_SCHEMA,
      },
    }),
  });

  if (!response.ok) {
    let detail = `Gemini API returned HTTP ${response.status}.`;
    try {
      const errorBody = await response.json();
      if (errorBody?.error?.message) {
        detail = errorBody.error.message;
      }
    } catch {
      // Ignore parse failures and keep generic HTTP error message.
    }

    const err = new Error(detail);
    err.statusCode = response.status === 400 || response.status === 429 ? response.status : 502;
    throw err;
  }

  const data = await response.json();
  const text = data?.candidates?.[0]?.content?.parts
    ?.map((part) => part.text || "")
    .join("")
    .trim();

  if (!text) {
    const err = new Error("Gemini returned an empty response. Please try again.");
    err.statusCode = 502;
    throw err;
  }

  return normalizeEvaluationResult(text, previousRound);
}
