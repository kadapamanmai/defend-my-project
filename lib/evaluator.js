const DEFAULT_MODEL = "gemini-3.8-flash";
const VALID_POINT_STATUSES = new Set(["covered", "vague", "missed"]);
const POINT_STATUS_RANK = { missed: 0, vague: 1, covered: 2 };
const VALID_CLAIM_STATUSES = new Set(["defended", "shaky", "unproven"]);
const CLAIM_STATUS_RANK = { unproven: 0, shaky: 1, defended: 2 };

const SYSTEM_INSTRUCTION = `You are a tough but fair technical and product interviewer running "Defend My Project".

Your job:
1. Evaluate how well the candidate explains and defends their project based on their short project description.
2. Judge ONLY what the builder can reasonably know about their own project (architecture, design choices, trade-offs, failure modes, edge cases, scope). Do NOT demand unknowable future telemetry or unrelated trivia.
3. NEVER invent facts, metrics, claims, or technical details not written by the candidate.
4. Be direct, demanding, and constructive—no fluff, no false praise.
5. Give HINTS only, NEVER model answers. A hint points out what angle, concrete detail, edge case, or trade-off the candidate must explain next. Never write sample paragraphs, scripts, or ready-to-copy answers.
6. Claim Check: pull the concrete claims made in the Project Description (stay faithful to their wording) and mark each "defended", "shaky", or "unproven" strictly based on the Candidate Explanation.
7. Caught You: copy an exact verbatim quote from the candidate's explanation (their weakest, vaguest, or most unsupported words) into caughtYouQuote, and ask exactly ONE hard follow-up question that quotes those exact words in quotation marks and challenges that weakest part.
8. Score fairly from 0 to 100 based on the gap map and defended claims:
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
    nextPractice: {
      type: "STRING",
      description:
        "On a retry, the single most important thing to practise next (1 concise sentence, no model answer). Empty string on the first round.",
    },
    caughtYouQuote: {
      type: "STRING",
      description:
        "Exact verbatim phrase (5-20 words) copied directly from the candidate's explanation representing their weakest or least supported claim.",
    },
    followUpQuestion: {
      type: "STRING",
      description:
        "Exactly one hard follow-up question that quotes caughtYouQuote verbatim in double quotes and challenges its weakest part.",
    },
    claims: {
      type: "ARRAY",
      description: "1 to 6 concrete claims pulled directly from the project description.",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          claim: {
            type: "STRING",
            description: "Claim taken directly from the project description, without inventing facts.",
          },
          status: {
            type: "STRING",
            enum: ["defended", "shaky", "unproven"],
          },
          reason: {
            type: "STRING",
            description: "1 concise sentence explaining why it is defended, shaky, or unproven based on the explanation.",
          },
        },
        required: ["id", "claim", "status", "reason"],
      },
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
    "nextPractice",
    "caughtYouQuote",
    "followUpQuestion",
    "claims",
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
- Claim Check: extract 1 to 6 specific claims made in the Project Description (ids "c1", "c2", ...). Do not invent claims or facts not present in the description. Mark each "defended", "shaky", or "unproven" based only on the Candidate Explanation.
- Gap Map: identify 3 to 5 essential key points (ids "p1", "p2", ...) required to credibly defend this specific project based on what the builder can reasonably know.
- Mark each point as "covered", "vague", or "missed".
- For every "vague" or "missed" point, provide a short hint telling the candidate what to think through—never a model answer. Set hint to "" when covered.
- Set improvementSummary, nextPractice, and each point's improvement to "".
- Caught You: copy an exact verbatim quote from the Candidate Explanation into caughtYouQuote and write one hard followUpQuestion that quotes those exact words and challenges the weakest part.`;
  }

  const lockedPoints = previousRound.points
    .map(
      (pt, index) =>
        `${index + 1}. id="${pt.id}" | label="${pt.label}" | previousStatus="${pt.status}" | previousFeedback="${pt.feedback}"`
    )
    .join("\n");

  const lockedClaims =
    Array.isArray(previousRound.claims) && previousRound.claims.length > 0
      ? previousRound.claims
          .map(
            (cl, index) =>
              `${index + 1}. id="${cl.id}" | claim="${cl.claim}" | previousStatus="${cl.status}" | previousReason="${cl.reason}"`
          )
          .join("\n")
      : "None provided from previous round; extract 1 to 6 claims directly from Project Description.";

  return `Project Description:
${projectDescription}

Previous Round Score: ${previousRound.score}/100
Previous Hard Follow-Up Question:
${previousRound.followUpQuestion}

Previous Candidate Explanation:
${previousRound.explanation}

Locked Key Points (YOU MUST KEEP THESE EXACT ids AND labels IN THE EXACT SAME ORDER):
${lockedPoints}

Locked Claims (KEEP THESE EXACT ids AND claims IN THE EXACT SAME ORDER):
${lockedClaims}

Candidate Retry Explanation:
${explanation}

Task (Retry Evaluation):
- Keep the EXACT same ${previousRound.points.length} key points (same id and label, same order). Do NOT add, remove, or rename points.
- Keep the EXACT same claims from Locked Claims (same id and claim, same order) and update each status ("defended", "shaky", or "unproven") and reason based on what the retry + prior explanation established.
- The candidate may have written a full rewrite OR focused on answering the follow-up question and filling prior gaps. Evaluate their demonstrated understanding across the retry (combined with previously established points unless contradicted), holding a tough but fair standard without inventing facts.
- Update each point's status ("covered", "vague", or "missed"), feedback, hint (hints only, "" if covered), and improvement (briefly state what improved or what is still missing compared to the previous round).
- Caught You: copy an exact verbatim quote from the Candidate Retry Explanation (or previous explanation if needed) into caughtYouQuote, and ask one hard followUpQuestion quoting those exact words and challenging the weakest remaining part.
- Provide an updated score (0-100) vs the previous ${previousRound.score}/100, a concise improvementSummary, and nextPractice (the single most important thing to practise next, no model answer).`;
}

/**
 * Aligns retry items against locked previous-round items while tracking status gains.
 */
function alignLockedItems({
  previousItems,
  rawItems,
  validStatuses,
  statusRank,
  mapLocked,
}) {
  const byId = new Map(
    rawItems.filter((item) => item && item.id).map((item) => [String(item.id), item])
  );

  return previousItems.map((prev, idx) => {
    const match = byId.get(String(prev.id)) || rawItems[idx] || {};
    const status = validStatuses.has(match.status) ? match.status : prev.status;
    const improved = (statusRank[status] ?? 0) > (statusRank[prev.status] ?? 0);
    return mapLocked(prev, match, status, improved);
  });
}

/**
 * Finds an exact verbatim match in source texts (preserving source casing).
 */
function findVerbatimSubstring(quote, sourceTexts) {
  const cleaned = String(quote || "").trim().replace(/^["'“”]+|["'“”]+$/g, "");
  if (!cleaned) return "";

  for (const text of sourceTexts) {
    if (!text) continue;
    const exactIdx = text.indexOf(cleaned);
    if (exactIdx !== -1) {
      return text.slice(exactIdx, exactIdx + cleaned.length);
    }
    const lowerIdx = text.toLowerCase().indexOf(cleaned.toLowerCase());
    if (lowerIdx !== -1) {
      return text.slice(lowerIdx, lowerIdx + cleaned.length);
    }
  }
  return "";
}

/**
 * Ensures the Caught You quote is anchored to user text and quoted in the follow-up.
 */
function normalizeCaughtYou(rawQuestion, rawQuote, sourceTexts) {
  let followUpQuestion = String(rawQuestion || "").trim();
  let caughtYouQuote = findVerbatimSubstring(rawQuote, sourceTexts);

  if (!caughtYouQuote && followUpQuestion) {
    const quotedMatch = followUpQuestion.match(/["“]([^"”]{4,180})["”]/);
    if (quotedMatch) {
      caughtYouQuote = findVerbatimSubstring(quotedMatch[1], sourceTexts);
    }
  }

  if (
    caughtYouQuote &&
    followUpQuestion &&
    !followUpQuestion.toLowerCase().includes(caughtYouQuote.toLowerCase())
  ) {
    followUpQuestion = `You said "${caughtYouQuote}" — ${followUpQuestion.charAt(0).toLowerCase()}${followUpQuestion.slice(1)}`;
  }

  return { caughtYouQuote, followUpQuestion };
}

/**
 * Normalizes and enforces structural guarantees on Gemini's evaluation response.
 */
export function normalizeEvaluationResult(raw, previousRound, explanation = "") {
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  const score = Math.max(0, Math.min(100, Math.round(Number(parsed?.score) || 0)));
  const rawPoints = Array.isArray(parsed?.points) ? parsed.points : [];
  const rawClaims = Array.isArray(parsed?.claims) ? parsed.claims : [];

  const points =
    previousRound && Array.isArray(previousRound.points) && previousRound.points.length > 0
      ? alignLockedItems({
          previousItems: previousRound.points,
          rawItems: rawPoints,
          validStatuses: VALID_POINT_STATUSES,
          statusRank: POINT_STATUS_RANK,
          mapLocked: (prev, match, status, improved) => ({
            id: String(prev.id),
            label: String(prev.label),
            status,
            previousStatus: prev.status,
            improved,
            feedback: String(match.feedback || "").trim() || prev.feedback,
            hint: status === "covered" ? "" : String(match.hint || "").trim(),
            improvement: String(match.improvement || "").trim(),
          }),
        })
      : rawPoints.slice(0, 5).map((pt, idx) => {
          const status = VALID_POINT_STATUSES.has(pt?.status) ? pt.status : "vague";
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

  if (!previousRound && points.length < 3) {
    throw new Error("Model returned fewer than 3 gap-map points.");
  }

  const claims =
    previousRound && Array.isArray(previousRound.claims) && previousRound.claims.length > 0
      ? alignLockedItems({
          previousItems: previousRound.claims,
          rawItems: rawClaims,
          validStatuses: VALID_CLAIM_STATUSES,
          statusRank: CLAIM_STATUS_RANK,
          mapLocked: (prev, match, status, improved) => ({
            id: String(prev.id),
            claim: String(prev.claim),
            status,
            previousStatus: prev.status,
            improved,
            reason: String(match.reason || "").trim() || prev.reason,
          }),
        })
      : rawClaims.slice(0, 6).map((cl, idx) => ({
          id: String(cl?.id || `c${idx + 1}`),
          claim: String(cl?.claim || "").trim(),
          status: VALID_CLAIM_STATUSES.has(cl?.status) ? cl.status : "unproven",
          previousStatus: null,
          improved: false,
          reason: String(cl?.reason || "").trim(),
        })).filter((cl) => cl.claim);

  const sourceTexts = [explanation, previousRound?.explanation || ""];
  const { caughtYouQuote, followUpQuestion } = normalizeCaughtYou(
    parsed?.followUpQuestion,
    parsed?.caughtYouQuote,
    sourceTexts
  );

  return {
    score,
    previousScore: previousRound ? previousRound.score : null,
    verdict: String(parsed?.verdict || "").trim(),
    improvementSummary: previousRound
      ? String(parsed?.improvementSummary || "").trim()
      : "",
    nextPractice: previousRound ? String(parsed?.nextPractice || "").trim() : "",
    caughtYouQuote,
    followUpQuestion,
    claims,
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
        temperature: 0.3,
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

  return normalizeEvaluationResult(text, previousRound, explanation);
}
