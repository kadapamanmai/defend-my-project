const state = {
  round: 0,
  projectDescription: "",
  lastExplanation: "",
  lastResult: null,
};

const els = {
  configBanner: document.getElementById("configBanner"),
  errorBanner: document.getElementById("errorBanner"),
  setupCard: document.getElementById("setupCard"),
  initialForm: document.getElementById("initialForm"),
  projectDescription: document.getElementById("projectDescription"),
  explanation: document.getElementById("explanation"),
  submitBtn: document.getElementById("submitBtn"),
  sampleBtn: document.getElementById("sampleBtn"),
  resultsSection: document.getElementById("resultsSection"),
  summaryCard: document.getElementById("summaryCard"),
  summaryTitle: document.getElementById("summaryTitle"),
  roundLabel: document.getElementById("roundLabel"),
  resetBtn: document.getElementById("resetBtn"),
  singleScoreView: document.getElementById("singleScoreView"),
  singleScoreValue: document.getElementById("singleScoreValue"),
  compareScoreView: document.getElementById("compareScoreView"),
  beforeScoreValue: document.getElementById("beforeScoreValue"),
  afterScoreValue: document.getElementById("afterScoreValue"),
  deltaBadge: document.getElementById("deltaBadge"),
  claimsDefendedCount: document.getElementById("claimsDefendedCount"),
  defenceClaimsMini: document.getElementById("defenceClaimsMini"),
  nextPracticeBox: document.getElementById("nextPracticeBox"),
  nextPracticeText: document.getElementById("nextPracticeText"),
  verdictText: document.getElementById("verdictText"),
  improvementSummaryText: document.getElementById("improvementSummaryText"),
  caughtYouQuoteBox: document.getElementById("caughtYouQuoteBox"),
  followUpText: document.getElementById("followUpText"),
  claimCheckSection: document.getElementById("claimCheckSection"),
  claimCheckList: document.getElementById("claimCheckList"),
  gapMapList: document.getElementById("gapMapList"),
  retryForm: document.getElementById("retryForm"),
  retryExplanation: document.getElementById("retryExplanation"),
  retryBtn: document.getElementById("retryBtn"),
  copyPrevBtn: document.getElementById("copyPrevBtn"),
};

function showError(message) {
  els.errorBanner.textContent = message;
  els.errorBanner.classList.remove("hidden");
}

function clearError() {
  els.errorBanner.textContent = "";
  els.errorBanner.classList.add("hidden");
}

function setBusy(button, busy, busyLabel, idleLabel) {
  button.disabled = busy;
  button.textContent = busy ? busyLabel : idleLabel;
}

async function checkHealth() {
  try {
    const res = await fetch("/api/health");
    if (!res.ok) return;
    const data = await res.json();
    els.configBanner.classList.toggle("hidden", Boolean(data.configured));
  } catch {
    // Ignore transient startup checks.
  }
}

async function evaluate({ projectDescription, explanation, previousRound }) {
  const res = await fetch("/api/evaluate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projectDescription, explanation, previousRound }),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(payload.error || `Request failed (${res.status}).`);
  }
  return payload;
}

function createStatusCard({ title, status, previousStatus, improved, bodyText, extraLines = [] }) {
  const card = document.createElement("article");
  card.className = "point-card";

  const top = document.createElement("div");
  top.className = "point-top";

  const heading = document.createElement("h3");
  heading.className = "point-title";
  heading.textContent = title;

  const badges = document.createElement("div");
  badges.className = "point-badges";

  if (improved && previousStatus) {
    const improvedPill = document.createElement("span");
    improvedPill.className = "improved-pill";
    improvedPill.textContent = `${previousStatus} → ${status}`;
    badges.appendChild(improvedPill);
  }

  const statusPill = document.createElement("span");
  statusPill.className = `status-pill status-${status}`;
  statusPill.textContent = status;
  badges.appendChild(statusPill);

  top.append(heading, badges);
  card.appendChild(top);

  const body = document.createElement("p");
  body.className = "point-feedback";
  body.textContent = bodyText;
  card.appendChild(body);

  for (const { className, text } of extraLines) {
    if (!text) continue;
    const line = document.createElement("p");
    line.className = className;
    line.textContent = text;
    card.appendChild(line);
  }

  return card;
}

function renderSummaryAndDefenceCard(result) {
  els.roundLabel.textContent = `Round ${state.round}`;
  const isRetry = result.previousScore !== null && result.previousScore !== undefined;

  els.summaryCard.classList.toggle("is-defence-card", isRetry);
  els.summaryTitle.classList.toggle("hidden", !isRetry);
  els.singleScoreView.classList.toggle("hidden", isRetry);
  els.compareScoreView.classList.toggle("hidden", !isRetry);

  if (!isRetry) {
    els.singleScoreValue.textContent = String(result.score);
  } else {
    els.beforeScoreValue.textContent = String(result.previousScore);
    els.afterScoreValue.textContent = String(result.score);

    const delta = result.score - result.previousScore;
    const sign = delta > 0 ? "+" : "";
    els.deltaBadge.textContent = `${sign}${delta} pts`;
    els.deltaBadge.className = `delta-pill ${
      delta > 0 ? "delta-up" : delta < 0 ? "delta-down" : "delta-flat"
    }`;

    const claims = Array.isArray(result.claims) ? result.claims : [];
    const defendedCount = claims.filter((c) => c.status === "defended").length;
    els.claimsDefendedCount.textContent =
      claims.length > 0 ? `${defendedCount} / ${claims.length} defended` : "0 claims";

    els.defenceClaimsMini.replaceChildren();
    for (const cl of claims) {
      const chip = document.createElement("span");
      chip.className = `mini-claim-chip status-${cl.status}`;
      chip.textContent = `${cl.status}: ${cl.claim}`;
      els.defenceClaimsMini.appendChild(chip);
    }

    if (result.nextPractice) {
      els.nextPracticeText.textContent = result.nextPractice;
      els.nextPracticeBox.classList.remove("hidden");
    } else {
      els.nextPracticeText.textContent = "";
      els.nextPracticeBox.classList.add("hidden");
    }
  }

  els.verdictText.textContent = result.verdict;

  if (result.improvementSummary) {
    els.improvementSummaryText.textContent = `What improved: ${result.improvementSummary}`;
    els.improvementSummaryText.classList.remove("hidden");
  } else {
    els.improvementSummaryText.textContent = "";
    els.improvementSummaryText.classList.add("hidden");
  }
}

function renderCaughtYou(result) {
  if (result.caughtYouQuote) {
    els.caughtYouQuoteBox.textContent = `“${result.caughtYouQuote}”`;
    els.caughtYouQuoteBox.classList.remove("hidden");
  } else {
    els.caughtYouQuoteBox.textContent = "";
    els.caughtYouQuoteBox.classList.add("hidden");
  }
  els.followUpText.textContent = result.followUpQuestion;
}

function renderClaimCheck(claims) {
  els.claimCheckList.replaceChildren();
  const list = Array.isArray(claims) ? claims : [];
  els.claimCheckSection.classList.toggle("hidden", list.length === 0);

  for (const cl of list) {
    els.claimCheckList.appendChild(
      createStatusCard({
        title: cl.claim,
        status: cl.status,
        previousStatus: cl.previousStatus,
        improved: cl.improved,
        bodyText: cl.reason,
      })
    );
  }
}

function renderGapMap(points) {
  els.gapMapList.replaceChildren();

  for (const pt of points) {
    els.gapMapList.appendChild(
      createStatusCard({
        title: pt.label,
        status: pt.status,
        previousStatus: pt.previousStatus,
        improved: pt.improved,
        bodyText: pt.feedback,
        extraLines: [
          {
            className: "point-progress",
            text: pt.improvement ? `Progress: ${pt.improvement}` : "",
          },
          {
            className: "point-hint",
            text: pt.hint ? `Hint: ${pt.hint}` : "",
          },
        ],
      })
    );
  }
}

function renderResults(result) {
  renderSummaryAndDefenceCard(result);
  renderCaughtYou(result);
  renderClaimCheck(result.claims);
  renderGapMap(result.points);

  els.setupCard.classList.add("hidden");
  els.sampleBtn.classList.add("hidden");
  els.resultsSection.classList.remove("hidden");
  els.resultsSection.scrollIntoView({ behavior: "smooth", block: "start" });
}

els.sampleBtn.addEventListener("click", () => {
  els.projectDescription.value =
    "QueueCut: a campus dining pre-order web app using React, Node.js, and Postgres that lets students pick 10-minute pickup slots to skip lunch lines and prevents kitchen overload.";
  els.explanation.value =
    "Students open the app, pick food from a cafeteria menu, and select a time slot so the kitchen cooks it before they arrive. It saves people from waiting 20 minutes in line and keeps everything fast.";
  clearError();
});

els.initialForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearError();

  const projectDescription = els.projectDescription.value.trim();
  const explanation = els.explanation.value.trim();
  if (!projectDescription || !explanation) {
    showError("Fill in both the project description and your explanation.");
    return;
  }

  setBusy(els.submitBtn, true, "Evaluating...", "Defend My Project");
  try {
    const result = await evaluate({ projectDescription, explanation, previousRound: null });
    state.round = 1;
    state.projectDescription = projectDescription;
    state.lastExplanation = explanation;
    state.lastResult = result;
    els.retryExplanation.value = "";
    renderResults(result);
  } catch (err) {
    showError(err.message);
  } finally {
    setBusy(els.submitBtn, false, "Evaluating...", "Defend My Project");
  }
});

els.retryForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearError();

  const retryText = els.retryExplanation.value.trim();
  if (!retryText) {
    showError("Write your retry explanation before submitting.");
    return;
  }

  setBusy(els.retryBtn, true, "Scoring Retry...", "Submit Retry");
  try {
    const previousRound = {
      score: state.lastResult.score,
      explanation: state.lastExplanation,
      followUpQuestion: state.lastResult.followUpQuestion,
      points: state.lastResult.points.map((pt) => ({
        id: pt.id,
        label: pt.label,
        status: pt.status,
        feedback: pt.feedback,
      })),
      claims: (state.lastResult.claims || []).map((cl) => ({
        id: cl.id,
        claim: cl.claim,
        status: cl.status,
        reason: cl.reason,
      })),
    };

    const result = await evaluate({
      projectDescription: state.projectDescription,
      explanation: retryText,
      previousRound,
    });

    state.round += 1;
    state.lastExplanation = retryText;
    state.lastResult = result;
    els.retryExplanation.value = "";
    renderResults(result);
  } catch (err) {
    showError(err.message);
  } finally {
    setBusy(els.retryBtn, false, "Scoring Retry...", "Submit Retry");
  }
});

els.copyPrevBtn.addEventListener("click", () => {
  if (state.lastExplanation) {
    els.retryExplanation.value = state.lastExplanation;
    els.retryExplanation.focus();
  }
});

els.resetBtn.addEventListener("click", () => {
  state.round = 0;
  state.projectDescription = "";
  state.lastExplanation = "";
  state.lastResult = null;
  els.initialForm.reset();
  els.retryForm.reset();
  clearError();
  els.resultsSection.classList.add("hidden");
  els.setupCard.classList.remove("hidden");
  els.sampleBtn.classList.remove("hidden");
  window.scrollTo({ top: 0, behavior: "smooth" });
});

checkHealth();
